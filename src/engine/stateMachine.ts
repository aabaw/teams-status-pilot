import { getCapturedPresenceAuth } from '../api/interceptor';
import {
  type PresenceApiResult,
  publishPresenceNote,
  pushForcedAvailability,
  resetForcedAvailability,
} from '../api/presenceClient';
import type { PilotStore } from '../storage/store';
import type { PilotState, PresenceStatus, RuntimeTelemetry } from '../types';
import { HumanSimulator, type RandomSource } from './humanSimulator';
import { evaluateSchedule } from './scheduleGuard';
import {
  installVisibilityKeepAlive,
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
  hasPresenceToken?: () => boolean;
  pulseActivity?: () => void;
  now?: () => number;
  random?: RandomSource;
  tickIntervalMs?: number;
}

const DEFAULT_TICK_MS = 5_000;
const USER_INPUT_THROTTLE_MS = 3_000;
const ACTIVITY_PULSE_INTERVAL_MS = 25_000;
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
  private readonly hasTokenFn: () => boolean;
  private readonly activityPulseFn: () => void;
  private readonly nowFn: () => number;
  private readonly tickIntervalMs: number;

  private unsubscribeStore: (() => void) | null = null;
  private removeInputListeners: (() => void) | null = null;
  private lastPushedStatus: PresenceStatus | null = null;
  private holdingOffHoursOverride = false;
  private activePublishedNoteKey: string | null = null;
  private hadPublishedNote = false;
  private lastInputHandledAt = 0;
  private lastActivityPulseAt = 0;
  private activeTickPromise: Promise<void> | null = null;
  private pendingRerun = false;
  private pendingForcePush = false;
  private suppressStoreEcho = false;

  private telemetry: RuntimeTelemetry = {
    tokenCaptured: false,
    inActiveCall: false,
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
    this.hasTokenFn = deps.hasPresenceToken ?? (() => getCapturedPresenceAuth() !== null);
    this.activityPulseFn = deps.pulseActivity ?? (() => void pulsePageActivity());
    this.nowFn = deps.now ?? Date.now;
    this.tickIntervalMs = deps.tickIntervalMs ?? DEFAULT_TICK_MS;
  }

  start(): void {
    installVisibilityKeepAlive(() => this.shouldForceActiveReport());
    this.attachUserInputListeners();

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
  }

  getTelemetry(): RuntimeTelemetry {
    return this.telemetry;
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
    void this.tick(true);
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

    if (this.telemetry.scheduleDormant || this.telemetry.inLunchWindow) {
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
    } else {
      this.updateTelemetry({ lastError: res.error });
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
    } else {
      this.updateTelemetry({
        tokenCaptured: this.hasTokenFn(),
        lastError: res.error,
      });
    }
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
        scheduleDormant: false,
        inLunchWindow: false,
        effectiveStatus: null,
        nextTransitionAt: null,
      });

      if (tokenCaptured && this.hadPublishedNote) {
        await this.syncPublishedNote(null);
      }
      await this.releaseActiveOverrideIfNeeded(state, tokenCaptured);
      return;
    }

    const resolved = this.resolveTarget(state, now);
    const keepClientActive =
      resolved.status !== null && IDLE_PROTECTED_STATUSES.has(resolved.status);
    syncWebLockKeepAlive(keepClientActive);

    this.updateTelemetry({
      tokenCaptured,
      scheduleDormant: resolved.scheduleDormant,
      inLunchWindow: resolved.inLunchWindow,
      effectiveStatus: resolved.status,
      nextTransitionAt: resolved.nextTransitionAt,
    });

    const desiredNote = this.resolveDesiredNote(
      state,
      resolved.status !== null && !resolved.scheduleDormant,
    );
    const needsNoteSync =
      desiredNote === null
        ? this.hadPublishedNote
        : this.activePublishedNoteKey !== desiredNote.key;

    if (!resolved.status) {
      this.lastActivityPulseAt = 0;
      if (tokenCaptured && needsNoteSync) {
        await this.syncPublishedNote(null);
      }
      await this.releaseActiveOverrideIfNeeded(state, tokenCaptured);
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

    const heartbeatMs = state.ui.heartbeatSeconds * 1000;
    const statusChanged = this.lastPushedStatus !== resolved.status;
    const leavingOffHours = !resolved.scheduleDormant && this.holdingOffHoursOverride;
    const heartbeatDue =
      this.telemetry.lastPushAt === null || now - this.telemetry.lastPushAt >= heartbeatMs;

    if (leavingOffHours || shouldForcePush || statusChanged || heartbeatDue) {
      const result = await this.pushPresenceFn(resolved.status);
      if (result.ok) {
        this.lastPushedStatus = resolved.status;
        this.holdingOffHoursOverride = resolved.scheduleDormant;
        this.persistServerOverrideFlag(true);
        this.updateTelemetry({
          lastPushAt: now,
          lastError: null,
        });
      } else {
        this.updateTelemetry({
          tokenCaptured: this.hasTokenFn(),
          lastError: result.error,
        });
      }
    }

    if (needsNoteSync) {
      await this.syncPublishedNote(desiredNote);
    }
  }

  private resolveDesiredNote(
    state: PilotState,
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
  ): Promise<void> {
    if (!desired) {
      if (this.hadPublishedNote) {
        const clearRes = await this.publishNoteFn('', null, false);
        if (clearRes.ok) {
          this.hadPublishedNote = false;
          this.activePublishedNoteKey = null;
        }
      }
      return;
    }

    if (this.activePublishedNoteKey === desired.key) {
      return;
    }

    const pubRes = await this.publishNoteFn(desired.message, desired.expiresAt, desired.pin);
    if (pubRes.ok) {
      this.activePublishedNoteKey = desired.key;
      this.hadPublishedNote = true;
    }
  }

  private resolveTarget(
    state: PilotState,
    now: number,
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

    const scheduleEval = evaluateSchedule(state.schedule, new Date(now));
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
