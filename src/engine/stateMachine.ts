import { getCapturedPresenceAuth } from '../api/interceptor';
import {
  type PresenceApiResult,
  publishPresenceNote,
  pushForcedAvailability,
} from '../api/presenceClient';
import type { PilotStore } from '../storage/store';
import type { PilotState, PresenceStatus, RuntimeTelemetry } from '../types';
import { HumanSimulator, type RandomSource } from './humanSimulator';
import { evaluateSchedule } from './scheduleGuard';
import { WorkerTimer, installVisibilityKeepAlive } from './workerTimer';

export type TelemetryListener = (telemetry: RuntimeTelemetry) => void;

export interface EngineDependencies {
  pushPresence?: (status: PresenceStatus) => Promise<PresenceApiResult>;
  publishNote?: (message: string, expiresAt: number | null) => Promise<PresenceApiResult>;
  hasPresenceToken?: () => boolean;
  now?: () => number;
  random?: RandomSource;
  tickIntervalMs?: number;
}

const DEFAULT_TICK_MS = 5_000;
const USER_INPUT_THROTTLE_MS = 3_000;

export class PilotEngine {
  private readonly store: PilotStore;
  private readonly simulator: HumanSimulator;
  private readonly timer = new WorkerTimer();
  private readonly listeners = new Set<TelemetryListener>();
  private readonly pushPresenceFn: (status: PresenceStatus) => Promise<PresenceApiResult>;
  private readonly publishNoteFn: (
    message: string,
    expiresAt: number | null,
  ) => Promise<PresenceApiResult>;
  private readonly hasTokenFn: () => boolean;
  private readonly nowFn: () => number;
  private readonly tickIntervalMs: number;

  private unsubscribeStore: (() => void) | null = null;
  private removeInputListeners: (() => void) | null = null;
  private lastPushedStatus: PresenceStatus | null = null;
  private activePublishedNoteKey: string | null = null;
  private hadPublishedTimedNote = false;
  private lastInputHandledAt = 0;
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
    this.publishNoteFn = deps.publishNote ?? publishPresenceNote;
    this.hasTokenFn = deps.hasPresenceToken ?? (() => getCapturedPresenceAuth() !== null);
    this.nowFn = deps.now ?? Date.now;
    this.tickIntervalMs = deps.tickIntervalMs ?? DEFAULT_TICK_MS;
  }

  start(): void {
    installVisibilityKeepAlive(() => this.shouldForceActiveReport());
    this.attachUserInputListeners();

    this.unsubscribeStore = this.store.subscribe((nextState) => {
      if (nextState.mode !== 'simulation') {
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
    return this.telemetry.effectiveStatus === 'Available';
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

    const state = this.store.getState();
    if (state.mode !== 'simulation') {
      return;
    }
    const snappedBack = this.simulator.notifyUserActivity(now, state.simulation);
    if (snappedBack) {
      void this.tick(true);
    }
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
    const tokenCaptured = this.telemetry.tokenCaptured || this.hasTokenFn();

    if (
      state.mode === 'timed' &&
      (!state.timedOverride.active || now >= state.timedOverride.expiresAt)
    ) {
      if (this.hadPublishedTimedNote && tokenCaptured) {
        await this.publishNoteFn('', null);
      }
      this.hadPublishedTimedNote = false;
      this.activePublishedNoteKey = null;
      this.suppressStoreEcho = true;
      try {
        state = this.store.clearTimedOverride();
      } finally {
        this.suppressStoreEcho = false;
      }
      shouldForcePush = true;
    }

    if (state.mode !== 'timed' && this.hadPublishedTimedNote && tokenCaptured) {
      await this.publishNoteFn('', null);
      this.hadPublishedTimedNote = false;
      this.activePublishedNoteKey = null;
    }

    const resolved = this.resolveTarget(state, now);

    this.updateTelemetry({
      tokenCaptured,
      scheduleDormant: resolved.scheduleDormant,
      inLunchWindow: resolved.inLunchWindow,
      effectiveStatus: resolved.status,
      nextTransitionAt: resolved.nextTransitionAt,
    });

    if (!resolved.status) {
      this.lastPushedStatus = null;
      return;
    }

    if (!tokenCaptured) {
      return;
    }

    if (state.mode === 'timed' && state.timedOverride.note.trim().length > 0) {
      const noteKey = `${state.timedOverride.startedAt}:${state.timedOverride.note}`;
      if (this.activePublishedNoteKey !== noteKey) {
        const noteRes = await this.publishNoteFn(
          state.timedOverride.note,
          state.timedOverride.expiresAt,
        );
        if (noteRes.ok) {
          this.activePublishedNoteKey = noteKey;
          this.hadPublishedTimedNote = true;
        }
      }
    }

    const heartbeatMs = state.ui.heartbeatSeconds * 1000;
    const statusChanged = this.lastPushedStatus !== resolved.status;
    const heartbeatDue =
      this.telemetry.lastPushAt === null || now - this.telemetry.lastPushAt >= heartbeatMs;

    if (shouldForcePush || statusChanged || heartbeatDue) {
      const result = await this.pushPresenceFn(resolved.status);
      if (result.ok) {
        this.lastPushedStatus = resolved.status;
        this.updateTelemetry({
          lastPushAt: now,
          lastError: null,
        });
      } else {
        this.updateTelemetry({
          lastError: result.error,
        });
      }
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

    if (state.mode === 'off') {
      return {
        status: null,
        nextTransitionAt: null,
        scheduleDormant: false,
        inLunchWindow: false,
      };
    }

    const scheduleEval = evaluateSchedule(state.schedule, new Date(now));
    if (!scheduleEval.active) {
      return {
        status: null,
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
    const onInput = (): void => {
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
