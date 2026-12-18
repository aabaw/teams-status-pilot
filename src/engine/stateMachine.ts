import {
  fetchCalendarViewFromGraph,
  findActiveBlockingMeeting,
  parseCalendarEventsPayload,
} from '../api/calendarSync';
import { getCapturedPresenceAuth, revalidateCapturedPresenceAuth } from '../api/interceptor';
import {
  type PresenceApiResult,
  publishPresenceNote,
  pushForcedAvailability,
  resetForcedAvailability,
} from '../api/presenceClient';
import { type PilotStore, recordPresenceActivity } from '../storage/store';
import type { CalendarEventWindow, PilotState, PresenceStatus, RuntimeTelemetry } from '../types';
import { HumanSimulator, type RandomSource } from './humanSimulator';
import { evaluateSchedule, formatLocalDateKey, type ScheduleEvaluation } from './scheduleGuard';
import {
  installVisibilityKeepAlive,
  isActuallyDocumentHidden,
  pulsePageActivity,
  syncWebLockKeepAlive,
  WorkerTimer,
} from './workerTimer';

export type TelemetryListener = (telemetry: RuntimeTelemetry) => void;

export interface EngineDependencies {
  pushPresence?: (status: PresenceStatus) => Promise<PresenceApiResult>;
  resetPresence?: () => Promise<PresenceApiResult>;
  publishNote?: (
    message: string,
    expiresAt: number | null,
    pinWhenMessaged?: boolean,
  ) => Promise<PresenceApiResult>;
  fetchCalendarEvents?: (
    nowMs: number,
    lookaheadHours?: number,
  ) => Promise<{ events: CalendarEventWindow[]; error: string | null }>;
  hasPresenceToken?: () => boolean;
  revalidateToken?: (nowMs: number) => boolean;
  isDocumentHidden?: () => boolean;
  pulseActivity?: () => void;
  now?: () => number;
  random?: RandomSource;
  tickIntervalMs?: number;
}

const DEFAULT_TICK_MS = 5_000;
const USER_INPUT_THROTTLE_MS = 3_000;
const ACTIVITY_PULSE_INTERVAL_MS = 25_000;
const PUSH_RETRY_BACKOFF_MS = 30_000;
const DRIFT_GRACE_AFTER_PUSH_MS = 10_000;
const WIDGET_HOST_ID = 'tsp-shadow-host';
const IDLE_PROTECTED_STATUSES: ReadonlySet<PresenceStatus> = new Set([
  'Available',
  'Busy',
  'DoNotDisturb',
  'BeRightBack',
]);

function isEventInsidePilotWidget(event: Event): boolean {
  if (typeof event.composedPath === 'function') {
    for (const target of event.composedPath()) {
      if (target instanceof Element && target.id === WIDGET_HOST_ID) {
        return true;
      }
    }
  }
  const direct = event.target;
  return direct instanceof Element && direct.id === WIDGET_HOST_ID;
}

export class PilotEngine {
  private readonly store: PilotStore;
  private readonly simulator: HumanSimulator;
  private readonly timer = new WorkerTimer();
  private readonly listeners = new Set<TelemetryListener>();
  private readonly pushPresenceFn: (status: PresenceStatus) => Promise<PresenceApiResult>;
  private readonly resetPresenceFn: () => Promise<PresenceApiResult>;
  private readonly publishNoteFn: (
    message: string,
    expiresAt: number | null,
    pinWhenMessaged?: boolean,
  ) => Promise<PresenceApiResult>;
  private readonly fetchCalendarFn: (
    nowMs: number,
    lookaheadHours?: number,
  ) => Promise<{ events: CalendarEventWindow[]; error: string | null }>;
  private readonly hasTokenFn: () => boolean;
  private readonly revalidateTokenFn: (nowMs: number) => boolean;
  private readonly isDocumentHiddenFn: () => boolean;
  private readonly activityPulseFn: () => void;
  private readonly nowFn: () => number;
  private readonly tickIntervalMs: number;

  private unsubscribeStore: (() => void) | null = null;
  private removeInputListeners: (() => void) | null = null;
  private detachWakeListeners: (() => void) | null = null;
  private lastPushedStatus: PresenceStatus | null = null;
  private holdingOffHoursOverride = false;
  private activePublishedNoteKey: string | null = null;
  private hadPublishedNote = false;
  private lastInputHandledAt = 0;
  private lastActivityPulseAt = 0;
  private lastTickWallClockAt = 0;
  private lastCalendarPollAt = 0;
  private calendarPollInFlight = false;
  private nextPushRetryAt = 0;
  private nextNoteRetryAt = 0;
  private lastPushErrorTarget: PresenceStatus | null = null;
  private cachedCalendarEvents: CalendarEventWindow[] = [];
  private activeTickPromise: Promise<void> | null = null;
  private pendingRerun = false;
  private pendingForcePush = false;
  private suppressStoreEcho = false;

  private telemetry: RuntimeTelemetry = {
    tokenCaptured: false,
    inActiveCall: false,
    inCalendarMeeting: false,
    calendarMeetingSubject: null,
    screenSharing: false,
    scheduleDormant: false,
    inLunchWindow: false,
    effectiveStatus: null,
    nextTransitionAt: null,
    lastPushAt: null,
    lastError: null,
  };

  constructor(store: PilotStore, deps: EngineDependencies = {}) {
    this.store = store;
    this.simulator = new HumanSimulator(deps.random);
    this.pushPresenceFn = deps.pushPresence ?? pushForcedAvailability;
    this.resetPresenceFn = deps.resetPresence ?? resetForcedAvailability;
    this.publishNoteFn = deps.publishNote ?? publishPresenceNote;
    this.fetchCalendarFn = deps.fetchCalendarEvents ?? fetchCalendarViewFromGraph;
    this.hasTokenFn = deps.hasPresenceToken ?? (() => getCapturedPresenceAuth() !== null);
    this.revalidateTokenFn =
      deps.revalidateToken ?? ((nowMs: number) => revalidateCapturedPresenceAuth(nowMs) !== null);
    this.isDocumentHiddenFn = deps.isDocumentHidden ?? isActuallyDocumentHidden;
    this.activityPulseFn = deps.pulseActivity ?? (() => void pulsePageActivity());
    this.nowFn = deps.now ?? Date.now;
    this.tickIntervalMs = deps.tickIntervalMs ?? DEFAULT_TICK_MS;
  }

  start(): void {
    installVisibilityKeepAlive(() => this.shouldForceActiveReport());
    this.attachUserInputListeners();
    this.attachWakeListeners();

    this.unsubscribeStore = this.store.subscribe((nextState) => {
      if (!nextState.pilotEnabled || nextState.mode !== 'simulation') {
        this.simulator.reset();
      }
      if (!this.suppressStoreEcho) {
        void this.tick(true);
      }
    });

    this.timer.start(this.tickIntervalMs, () => {
      void this.tick(false);
    });

    void this.tick(true);
  }

  stop(): void {
    this.timer.stop();
    syncWebLockKeepAlive(false);
    if (this.unsubscribeStore) {
      this.unsubscribeStore();
      this.unsubscribeStore = null;
    }
    if (this.removeInputListeners) {
      this.removeInputListeners();
      this.removeInputListeners = null;
    }
    if (this.detachWakeListeners) {
      this.detachWakeListeners();
      this.detachWakeListeners = null;
    }
  }

  getTelemetry(): RuntimeTelemetry {
    return this.telemetry;
  }

  getSimulationMeter(now = this.nowFn()) {
    const state = this.store.getState();
    return this.simulator.getMeterSnapshot(now, state.simulation, 60);
  }

  subscribeTelemetry(listener: TelemetryListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  shouldForceActiveReport(): boolean {
    const status = this.telemetry.effectiveStatus;
    return status !== null && IDLE_PROTECTED_STATUSES.has(status);
  }

  notifyTokenCaptured(): void {
    const alreadyCaptured = this.telemetry.tokenCaptured;
    this.updateTelemetry({ tokenCaptured: true });
    if (!alreadyCaptured) {
      void this.tick(true);
    }
  }

  notifyCallActivity(inActiveCall: boolean): void {
    if (this.telemetry.inActiveCall === inActiveCall) {
      return;
    }
    this.updateTelemetry({ inActiveCall });
    const state = this.store.getState();
    const willPause = state.mode === 'simulation' && state.simulation.pauseDuringCalls;
    recordPresenceActivity({
      timestamp: this.nowFn(),
      kind: 'status-reset',
      summary: inActiveCall
        ? willPause
          ? 'Active call detected - pausing simulation'
          : 'Active call detected'
        : 'Call ended',
      status: null,
    });
    void this.tick(true);
  }

  notifyObservedOwnPresence(observed: PresenceStatus): void {
    const now = this.nowFn();
    const effective = this.telemetry.effectiveStatus;
    if (!effective || observed === effective) {
      return;
    }
    if (
      this.telemetry.lastPushAt !== null &&
      now - this.telemetry.lastPushAt < DRIFT_GRACE_AFTER_PUSH_MS
    ) {
      return;
    }
    if (now < this.nextPushRetryAt) {
      return;
    }
    this.lastPushedStatus = null;
    recordPresenceActivity({
      timestamp: now,
      kind: 'wake-recovery',
      summary: `External drift (${observed}) - restoring ${effective}`,
      status: effective,
    });
    void this.tick(true);
  }

  setCalendarEvents(events: CalendarEventWindow[]): void {
    this.cachedCalendarEvents = events;
    void this.tick(false);
  }

  notifyCalendarPayload(payload: unknown, allowEmpty = false): void {
    const parsed = parseCalendarEventsPayload(payload);
    if (parsed.length === 0 && !allowEmpty) {
      return;
    }
    this.cachedCalendarEvents = parsed;
    void this.tick(false);
  }

  notifyScreenSharing(screenSharing: boolean): void {
    if (this.telemetry.screenSharing === screenSharing) {
      return;
    }
    this.updateTelemetry({ screenSharing });
  }

  notifyUserInteraction(): void {
    const now = this.nowFn();
    if (now - this.lastInputHandledAt < USER_INPUT_THROTTLE_MS) {
      return;
    }
    this.lastInputHandledAt = now;

    if (
      this.telemetry.scheduleDormant ||
      this.telemetry.inLunchWindow ||
      this.telemetry.inCalendarMeeting
    ) {
      return;
    }
    const state = this.store.getState();
    if (!state.pilotEnabled || state.mode !== 'simulation') {
      return;
    }
    const snappedBack = this.simulator.notifyUserActivity(now, state.simulation);
    if (snappedBack) {
      void this.tick(true);
    }
  }

  async resetNativePresenceNow(): Promise<PresenceApiResult> {
    const res = await this.resetPresenceFn();
    if (res.ok) {
      this.lastPushedStatus = null;
      this.holdingOffHoursOverride = false;
      this.persistServerOverrideFlag(false);
      this.updateTelemetry({ lastError: null });
      recordPresenceActivity({
        timestamp: this.nowFn(),
        kind: 'status-reset',
        summary: 'Released manual override to native Teams',
        status: null,
      });
    } else {
      this.updateTelemetry({ lastError: res.error });
      recordPresenceActivity({
        timestamp: this.nowFn(),
        kind: 'api-error',
        summary: res.error ?? 'Reset failed',
        status: null,
      });
    }
    return res;
  }

  async tick(forcePush = false): Promise<void> {
    if (this.activeTickPromise) {
      this.pendingRerun = true;
      if (forcePush) {
        this.pendingForcePush = true;
      }
      await this.activeTickPromise;
      return;
    }

    const runPromise = this.runTickLoop(forcePush);
    this.activeTickPromise = runPromise;
    try {
      await runPromise;
    } finally {
      this.activeTickPromise = null;
    }
  }

  private persistServerOverrideFlag(active: boolean): void {
    if (this.store.getState().serverOverrideActive === active) {
      return;
    }
    this.suppressStoreEcho = true;
    try {
      this.store.setServerOverrideActive(active);
    } finally {
      this.suppressStoreEcho = false;
    }
  }

  private async releaseActiveOverrideIfNeeded(
    state: PilotState,
    tokenCaptured: boolean,
    now: number,
  ): Promise<void> {
    const hasOverride =
      this.lastPushedStatus !== null || this.holdingOffHoursOverride || state.serverOverrideActive;

    if (!hasOverride || !tokenCaptured) {
      return;
    }

    const res = await this.resetPresenceFn();
    if (res.ok) {
      this.lastPushedStatus = null;
      this.holdingOffHoursOverride = false;
      this.persistServerOverrideFlag(false);
      this.updateTelemetry({ lastError: null });
      recordPresenceActivity({
        timestamp: now,
        kind: 'status-reset',
        summary: 'Released override to native Teams',
        status: null,
      });
    } else {
      this.updateTelemetry({
        tokenCaptured: this.hasTokenFn(),
        lastError: res.error,
      });
    }
  }

  private maybePollCalendar(state: PilotState, now: number): void {
    if (!state.calendar.autoYieldInMeetings || this.calendarPollInFlight) {
      return;
    }
    const pollMs = Math.max(2, state.calendar.pollMinutes) * 60_000;
    if (this.lastCalendarPollAt !== 0 && now - this.lastCalendarPollAt < pollMs) {
      return;
    }
    this.lastCalendarPollAt = now;
    this.calendarPollInFlight = true;
    void this.fetchCalendarFn(now, 12)
      .then((res) => {
        if (!res.error) {
          this.cachedCalendarEvents = res.events;
          void this.tick(false);
        }
      })
      .catch(() => {
        // Passive calendar cache remains available
      })
      .finally(() => {
        this.calendarPollInFlight = false;
      });
  }

  private async runTickLoop(initialForcePush: boolean): Promise<void> {
    let shouldForcePush = initialForcePush;
    let keepRunning = true;

    while (keepRunning) {
      this.pendingRerun = false;
      this.pendingForcePush = false;
      await this.executeSingleTick(shouldForcePush);
      keepRunning = this.pendingRerun;
      shouldForcePush = this.pendingForcePush;
    }
  }

  private async executeSingleTick(initialForcePush: boolean): Promise<void> {
    let shouldForcePush = initialForcePush;
    const now = this.nowFn();
    let state = this.store.getState();

    // Detect laptop sleep / hibernate / tab freeze via wall-clock gap
    const wakeThresholdMs = Math.max(20_000, this.tickIntervalMs * 3);
    const wokeFromSleep =
      this.lastTickWallClockAt > 0 && now - this.lastTickWallClockAt >= wakeThresholdMs;
    this.lastTickWallClockAt = now;

    if (wokeFromSleep) {
      this.revalidateTokenFn(now);
      this.activePublishedNoteKey = null;
      this.lastPushedStatus = null;
      this.nextPushRetryAt = 0;
      this.nextNoteRetryAt = 0;
      this.lastPushErrorTarget = null;
      shouldForcePush = true;
      recordPresenceActivity({
        timestamp: now,
        kind: 'wake-recovery',
        summary: 'Wake/reconnect detected - re-validating token & syncing',
        status: null,
      });
    }

    const tokenCaptured = this.hasTokenFn();

    if (
      state.mode === 'timed' &&
      (!state.timedOverride.active || now >= state.timedOverride.expiresAt)
    ) {
      this.suppressStoreEcho = true;
      try {
        state = this.store.clearTimedOverride();
      } finally {
        this.suppressStoreEcho = false;
      }
      shouldForcePush = true;
    }

    if (!state.pilotEnabled) {
      syncWebLockKeepAlive(false);
      this.lastActivityPulseAt = 0;
      this.updateTelemetry({
        tokenCaptured,
        inCalendarMeeting: false,
        calendarMeetingSubject: null,
        scheduleDormant: false,
        inLunchWindow: false,
        effectiveStatus: null,
        nextTransitionAt: null,
      });

      if (tokenCaptured && this.hadPublishedNote) {
        await this.syncPublishedNote(null);
      }
      await this.releaseActiveOverrideIfNeeded(state, tokenCaptured, now);
      return;
    }

    this.maybePollCalendar(state, now);

    const scheduleEval = evaluateSchedule(state.schedule, new Date(now));
    const activeMeeting = findActiveBlockingMeeting(this.cachedCalendarEvents, state.calendar, now);
    const calendarYieldActive =
      scheduleEval.active &&
      !scheduleEval.inLunch &&
      state.mode !== 'timed' &&
      state.mode !== 'off' &&
      activeMeeting !== null;

    if (calendarYieldActive !== this.telemetry.inCalendarMeeting) {
      recordPresenceActivity({
        timestamp: now,
        kind: 'calendar-yield',
        summary: calendarYieldActive
          ? `Calendar yield: ${activeMeeting?.subject ?? 'Meeting'}`
          : 'Calendar meeting ended - resuming Pilot',
        status: null,
      });
    }

    const resolved = this.resolveTarget(state, now, scheduleEval, calendarYieldActive);
    const keepClientActive =
      resolved.status !== null && IDLE_PROTECTED_STATUSES.has(resolved.status);
    syncWebLockKeepAlive(keepClientActive);

    this.updateTelemetry({
      tokenCaptured,
      inCalendarMeeting: calendarYieldActive,
      calendarMeetingSubject: calendarYieldActive ? (activeMeeting?.subject ?? 'Meeting') : null,
      scheduleDormant: resolved.scheduleDormant,
      inLunchWindow: resolved.inLunchWindow,
      effectiveStatus: resolved.status,
      nextTransitionAt: resolved.nextTransitionAt,
    });

    const desiredNote = this.resolveDesiredNote(state, now, scheduleEval, resolved.status !== null);
    const needsNoteSync =
      desiredNote === null
        ? this.hadPublishedNote
        : this.activePublishedNoteKey !== desiredNote.key;

    if (!resolved.status) {
      this.lastActivityPulseAt = 0;
      if (tokenCaptured && needsNoteSync && (shouldForcePush || now >= this.nextNoteRetryAt)) {
        const noteOk = await this.syncPublishedNote(null);
        this.nextNoteRetryAt = noteOk ? 0 : now + PUSH_RETRY_BACKOFF_MS;
      }
      await this.releaseActiveOverrideIfNeeded(state, tokenCaptured, now);
      return;
    }

    if (keepClientActive) {
      const pulseDue =
        this.lastActivityPulseAt === 0 ||
        now - this.lastActivityPulseAt >= ACTIVITY_PULSE_INTERVAL_MS;
      if (shouldForcePush || pulseDue) {
        this.activityPulseFn();
        this.lastActivityPulseAt = now;
      }
    } else {
      this.lastActivityPulseAt = 0;
    }

    if (!tokenCaptured) {
      return;
    }

    const hiddenFallbackMs = Math.max(60, state.ui.heartbeatSeconds) * 1000;
    const statusChanged = this.lastPushedStatus !== resolved.status;
    const leavingOffHours = !resolved.scheduleDormant && this.holdingOffHoursOverride;
    const hiddenTabFallbackDue =
      resolved.status === 'Available' &&
      this.isDocumentHiddenFn() &&
      (this.telemetry.lastPushAt === null || now - this.telemetry.lastPushAt >= hiddenFallbackMs);

    if (statusChanged && this.lastPushErrorTarget !== resolved.status) {
      this.nextPushRetryAt = 0;
    }

    const wantsPush = leavingOffHours || shouldForcePush || statusChanged || hiddenTabFallbackDue;
    const retryAllowed = shouldForcePush || now >= this.nextPushRetryAt;

    if (wantsPush && retryAllowed) {
      const result = await this.pushPresenceFn(resolved.status);
      if (result.ok) {
        const previousStatus = this.lastPushedStatus;
        this.lastPushedStatus = resolved.status;
        this.nextPushRetryAt = 0;
        this.lastPushErrorTarget = null;
        this.holdingOffHoursOverride = resolved.scheduleDormant;
        this.persistServerOverrideFlag(true);
        this.updateTelemetry({
          lastPushAt: now,
          lastError: null,
        });
        if (previousStatus !== resolved.status || wokeFromSleep) {
          recordPresenceActivity({
            timestamp: now,
            kind: 'status-pushed',
            summary: resolved.scheduleDormant
              ? `Off-hours -> ${resolved.status}`
              : resolved.inLunchWindow
                ? `Lunch -> ${resolved.status}`
                : `Active -> ${resolved.status}`,
            status: resolved.status,
          });
        }
      } else {
        this.nextPushRetryAt = now + PUSH_RETRY_BACKOFF_MS;
        this.lastPushErrorTarget = resolved.status;
        this.updateTelemetry({
          tokenCaptured: this.hasTokenFn(),
          lastError: result.error,
        });
        recordPresenceActivity({
          timestamp: now,
          kind: 'api-error',
          summary: result.error ?? 'Presence push failed',
          status: resolved.status,
        });
      }
    }

    if (needsNoteSync && (shouldForcePush || now >= this.nextNoteRetryAt)) {
      const noteOk = await this.syncPublishedNote(desiredNote);
      this.nextNoteRetryAt = noteOk ? 0 : now + PUSH_RETRY_BACKOFF_MS;
    }
  }

  private resolveDesiredNote(
    state: PilotState,
    now: number,
    scheduleEval: ScheduleEvaluation,
    isActivelyManagingPresence: boolean,
  ): { key: string; message: string; expiresAt: number | null; pin: boolean } | null {
    if (!isActivelyManagingPresence) {
      return null;
    }
    const pin = state.ui.pinNotesWhenMessaged;

    if (state.mode === 'timed' && state.timedOverride.note.trim().length > 0) {
      const msg = state.timedOverride.note.trim();
      return {
        key: `timed:${state.timedOverride.startedAt}:${pin ? 1 : 0}:${msg}`,
        message: msg,
        expiresAt: state.timedOverride.expiresAt,
        pin,
      };
    }

    if (!scheduleEval.active) {
      const offNote = state.schedule.offHoursNote.trim();
      if (offNote.length > 0) {
        return {
          key: `off-hours:${pin ? 1 : 0}:${offNote}`,
          message: offNote,
          expiresAt: null,
          pin,
        };
      }
      return null;
    }

    if (scheduleEval.inLunch) {
      const lunchNote = (state.schedule.lunch.note ?? '').trim();
      if (lunchNote.length > 0) {
        const dayKey = formatLocalDateKey(new Date(now));
        return {
          key: `lunch:${dayKey}:${pin ? 1 : 0}:${lunchNote}`,
          message: lunchNote,
          expiresAt: scheduleEval.windowEndsAt,
          pin,
        };
      }
      return null;
    }

    if (state.mode === 'fixed' && state.fixedNote.trim().length > 0) {
      const msg = state.fixedNote.trim();
      return {
        key: `fixed:${pin ? 1 : 0}:${msg}`,
        message: msg,
        expiresAt: null,
        pin,
      };
    }
    return null;
  }

  private async syncPublishedNote(
    desired: { key: string; message: string; expiresAt: number | null; pin: boolean } | null,
  ): Promise<boolean> {
    if (!desired) {
      if (this.hadPublishedNote) {
        const clearRes = await this.publishNoteFn('', null, false);
        if (clearRes.ok) {
          this.hadPublishedNote = false;
          this.activePublishedNoteKey = null;
          recordPresenceActivity({
            timestamp: this.nowFn(),
            kind: 'note-updated',
            summary: 'Cleared Teams status note',
            status: null,
          });
          return true;
        }
        return false;
      }
      return true;
    }

    if (this.activePublishedNoteKey === desired.key) {
      return true;
    }

    const pubRes = await this.publishNoteFn(desired.message, desired.expiresAt, desired.pin);
    if (pubRes.ok) {
      this.activePublishedNoteKey = desired.key;
      this.hadPublishedNote = true;
      recordPresenceActivity({
        timestamp: this.nowFn(),
        kind: 'note-updated',
        summary: `Note: "${desired.message}"`,
        status: null,
      });
      return true;
    }
    return false;
  }

  private resolveTarget(
    state: PilotState,
    now: number,
    scheduleEval: ScheduleEvaluation,
    calendarYieldActive: boolean,
  ): {
    status: PresenceStatus | null;
    nextTransitionAt: number | null;
    scheduleDormant: boolean;
    inLunchWindow: boolean;
  } {
    if (state.mode === 'timed' && state.timedOverride.active) {
      return {
        status: state.timedOverride.status,
        nextTransitionAt: state.timedOverride.expiresAt,
        scheduleDormant: false,
        inLunchWindow: false,
      };
    }
    if (!scheduleEval.active) {
      const offStatus: PresenceStatus | null =
        state.schedule.offHoursBehavior === 'offline'
          ? 'Offline'
          : state.schedule.offHoursBehavior === 'away'
            ? 'Away'
            : null;
      return {
        status: offStatus,
        nextTransitionAt: null,
        scheduleDormant: true,
        inLunchWindow: false,
      };
    }

    if (scheduleEval.inLunch && scheduleEval.lunchStatus) {
      return {
        status: scheduleEval.lunchStatus,
        nextTransitionAt: scheduleEval.windowEndsAt,
        scheduleDormant: false,
        inLunchWindow: true,
      };
    }

    if (calendarYieldActive) {
      return {
        status: null,
        nextTransitionAt: null,
        scheduleDormant: false,
        inLunchWindow: false,
      };
    }

    if (state.mode === 'off') {
      return {
        status: null,
        nextTransitionAt: scheduleEval.windowEndsAt,
        scheduleDormant: false,
        inLunchWindow: false,
      };
    }

    if (state.mode === 'fixed') {
      return {
        status: state.fixedStatus,
        nextTransitionAt: scheduleEval.windowEndsAt,
        scheduleDormant: false,
        inLunchWindow: false,
      };
    }

    // Simulation mode
    if (this.telemetry.inActiveCall && state.simulation.pauseDuringCalls) {
      return {
        status: null,
        nextTransitionAt: null,
        scheduleDormant: false,
        inLunchWindow: false,
      };
    }

    const sim = this.simulator.evaluate(now, state.simulation);
    return {
      status: sim.status,
      nextTransitionAt: sim.nextTransitionAt,
      scheduleDormant: false,
      inLunchWindow: false,
    };
  }

  private attachUserInputListeners(): void {
    if (typeof window === 'undefined' || this.removeInputListeners) {
      return;
    }
    const onInput = (event: Event): void => {
      if (!event.isTrusted || isEventInsidePilotWidget(event)) {
        return;
      }
      this.notifyUserInteraction();
    };
    const events = ['keydown', 'mousedown', 'pointerdown', 'wheel'] as const;
    for (const eventName of events) {
      window.addEventListener(eventName, onInput, { passive: true, capture: true });
    }
    this.removeInputListeners = () => {
      for (const eventName of events) {
        window.removeEventListener(eventName, onInput, true);
      }
    };
  }

  private attachWakeListeners(): void {
    if (typeof window === 'undefined' || this.detachWakeListeners) {
      return;
    }
    const onReconnect = (): void => {
      const now = this.nowFn();
      this.revalidateTokenFn(now);
      this.activePublishedNoteKey = null;
      this.lastPushedStatus = null;
      this.nextPushRetryAt = 0;
      this.nextNoteRetryAt = 0;
      this.lastPushErrorTarget = null;
      recordPresenceActivity({
        timestamp: now,
        kind: 'wake-recovery',
        summary: 'Network reconnected - re-validating token',
        status: null,
      });
      void this.tick(true);
    };
    window.addEventListener('online', onReconnect);
    this.detachWakeListeners = () => {
      window.removeEventListener('online', onReconnect);
    };
  }

  private updateTelemetry(patch: Partial<RuntimeTelemetry>): void {
    this.telemetry = {
      ...this.telemetry,
      ...patch,
    };
    for (const listener of this.listeners) {
      listener(this.telemetry);
    }
  }
}
