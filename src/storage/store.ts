import {
  type BaseMode,
  type CalendarYieldConfig,
  type LunchConfig,
  type OffHoursBehavior,
  type PilotMode,
  type PilotState,
  PRESENCE_STATUSES,
  type PresenceActivityEntry,
  type PresenceStatus,
  type ScheduleConfig,
  type SessionDiagnosticEntry,
  type SessionGuardConfig,
  type SimulationConfig,
  type StatusMacro,
  type SyncedWorkHours,
  type UiConfig,
} from '../types';
import { createDefaultState, SCHEMA_VERSION } from './defaults';
import { gmDelete, gmGet, gmSet, gmSubscribe } from './gmBridge';

export const STATE_STORAGE_KEY = 'tsp_pilot_state_v1';
export const DIAGNOSTICS_STORAGE_KEY = 'tsp_session_diagnostics_v1';
export const ACTIVITY_LOG_STORAGE_KEY = 'tsp_activity_log_v1';
export const MAX_DIAGNOSTIC_ENTRIES = 25;
export const MAX_ACTIVITY_LOG_ENTRIES = 30;

export type StateListener = (state: PilotState) => void;
export type BackupImportMode = 'all' | 'macros-only';

export interface BackupImportResult {
  ok: boolean;
  macroCount: number;
  error: string | null;
}

function clampInt(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.round(value)));
}

function normalizeOffHoursBehavior(value: unknown, fallback: OffHoursBehavior): OffHoursBehavior {
  if (value === 'native' || value === 'offline' || value === 'away') {
    return value;
  }
  if (value === 'release') {
    return 'native';
  }
  return fallback;
}

function isValidStatus(value: unknown): value is PresenceStatus {
  return typeof value === 'string' && PRESENCE_STATUSES.includes(value as PresenceStatus);
}

function normalizeState(raw: Partial<PilotState> | null | undefined, now = Date.now()): PilotState {
  const defaults = createDefaultState();
  if (!raw || typeof raw !== 'object') {
    return defaults;
  }

  const rawSim: Partial<SimulationConfig> = raw.simulation ?? {};
  const minBreak = clampInt(
    rawSim.minBreakMinutes ?? defaults.simulation.minBreakMinutes,
    1,
    30,
    defaults.simulation.minBreakMinutes,
  );
  const maxBreak = clampInt(
    rawSim.maxBreakMinutes ?? defaults.simulation.maxBreakMinutes,
    minBreak,
    45,
    Math.max(minBreak, defaults.simulation.maxBreakMinutes),
  );

  const simulation: SimulationConfig = {
    availablePercent: clampInt(
      rawSim.availablePercent ?? defaults.simulation.availablePercent,
      10,
      95,
      defaults.simulation.availablePercent,
    ),
    minBreakMinutes: minBreak,
    maxBreakMinutes: maxBreak,
    smartInputYield:
      typeof rawSim.smartInputYield === 'boolean'
        ? rawSim.smartInputYield
        : defaults.simulation.smartInputYield,
    pauseDuringCalls:
      typeof rawSim.pauseDuringCalls === 'boolean'
        ? rawSim.pauseDuringCalls
        : defaults.simulation.pauseDuringCalls,
  };

  const rawUi: Partial<UiConfig> = raw.ui ?? {};
  const ui: UiConfig = {
    ...defaults.ui,
    ...rawUi,
    enableMacroShortcuts:
      typeof rawUi.enableMacroShortcuts === 'boolean'
        ? rawUi.enableMacroShortcuts
        : defaults.ui.enableMacroShortcuts,
    pillPosition: {
      ...defaults.ui.pillPosition,
      ...(rawUi.pillPosition ?? {}),
    },
    heartbeatSeconds: clampInt(
      rawUi.heartbeatSeconds ?? defaults.ui.heartbeatSeconds,
      20,
      180,
      defaults.ui.heartbeatSeconds,
    ),
    pinNotesWhenMessaged:
      typeof rawUi.pinNotesWhenMessaged === 'boolean'
        ? rawUi.pinNotesWhenMessaged
        : defaults.ui.pinNotesWhenMessaged,
  };

  const rawSchedule: Partial<ScheduleConfig> = raw.schedule ?? {};
  const rawLunch: Partial<LunchConfig> = rawSchedule.lunch ?? {};
  const schedule: ScheduleConfig = {
    source: rawSchedule.source ?? defaults.schedule.source,
    offHoursBehavior: normalizeOffHoursBehavior(
      rawSchedule.offHoursBehavior,
      defaults.schedule.offHoursBehavior,
    ),
    offHoursNote:
      typeof rawSchedule.offHoursNote === 'string'
        ? rawSchedule.offHoursNote
        : defaults.schedule.offHoursNote,
    manualDays: {
      ...defaults.schedule.manualDays,
      ...(rawSchedule.manualDays ?? {}),
    },
    synced: {
      ...defaults.schedule.synced,
      ...(rawSchedule.synced ?? {}),
      days: {
        ...defaults.schedule.synced.days,
        ...(rawSchedule.synced?.days ?? {}),
      },
    },
    lunch: {
      ...defaults.schedule.lunch,
      ...rawLunch,
      jitterMinutes: clampInt(
        rawLunch.jitterMinutes ?? defaults.schedule.lunch.jitterMinutes,
        0,
        30,
        defaults.schedule.lunch.jitterMinutes,
      ),
      note:
        typeof rawLunch.note === 'string' ? rawLunch.note : (defaults.schedule.lunch.note ?? ''),
    },
  };

  const rawCal: Partial<CalendarYieldConfig> = raw.calendar ?? {};
  const calendar: CalendarYieldConfig = {
    autoYieldInMeetings:
      typeof rawCal.autoYieldInMeetings === 'boolean'
        ? rawCal.autoYieldInMeetings
        : defaults.calendar.autoYieldInMeetings,
    includeTentative:
      typeof rawCal.includeTentative === 'boolean'
        ? rawCal.includeTentative
        : defaults.calendar.includeTentative,
    includeAllDayBusy:
      typeof rawCal.includeAllDayBusy === 'boolean'
        ? rawCal.includeAllDayBusy
        : defaults.calendar.includeAllDayBusy,
    pollMinutes: clampInt(
      rawCal.pollMinutes ?? defaults.calendar.pollMinutes,
      2,
      60,
      defaults.calendar.pollMinutes,
    ),
  };

  const rawGuard: Partial<SessionGuardConfig> = raw.sessionGuard ?? {};
  const sessionGuard: SessionGuardConfig = {
    ...defaults.sessionGuard,
    ...rawGuard,
    maxAutoRetriesPerHour: clampInt(
      rawGuard.maxAutoRetriesPerHour ?? defaults.sessionGuard.maxAutoRetriesPerHour,
      1,
      10,
      defaults.sessionGuard.maxAutoRetriesPerHour,
    ),
  };

  const macros = Array.isArray(raw.macros)
    ? raw.macros
        .filter(
          (item): item is StatusMacro =>
            Boolean(item) &&
            typeof item.id === 'string' &&
            typeof item.label === 'string' &&
            isValidStatus(item.status),
        )
        .map((item) => ({
          id: item.id,
          label: item.label,
          status: item.status,
          durationMinutes: clampInt(item.durationMinutes, 0, 720, 30),
          note: typeof item.note === 'string' ? item.note : '',
          shortcut: typeof item.shortcut === 'string' ? item.shortcut.trim() : '',
        }))
    : defaults.macros;

  const timedOverride = {
    ...defaults.timedOverride,
    ...(raw.timedOverride ?? {}),
  };

  let mode: PilotMode = raw.mode ?? defaults.mode;
  if (mode === 'timed') {
    if (!timedOverride.active || timedOverride.expiresAt <= now) {
      mode = timedOverride.returnMode;
      timedOverride.active = false;
    }
  } else {
    timedOverride.active = false;
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    pilotEnabled: typeof raw.pilotEnabled === 'boolean' ? raw.pilotEnabled : defaults.pilotEnabled,
    serverOverrideActive:
      typeof raw.serverOverrideActive === 'boolean'
        ? raw.serverOverrideActive
        : defaults.serverOverrideActive,
    mode,
    fixedStatus: isValidStatus(raw.fixedStatus) ? raw.fixedStatus : defaults.fixedStatus,
    fixedNote: typeof raw.fixedNote === 'string' ? raw.fixedNote : defaults.fixedNote,
    simulation,
    timedOverride,
    macros,
    schedule,
    calendar,
    sessionGuard,
    ui,
  };
}

export class PilotStore {
  private state: PilotState;
  private readonly listeners = new Set<StateListener>();
  private unsubscribeRemote: (() => void) | null = null;

  constructor() {
    this.state = normalizeState(gmGet<Partial<PilotState> | null>(STATE_STORAGE_KEY, null));
    this.unsubscribeRemote = gmSubscribe<Partial<PilotState>>(
      STATE_STORAGE_KEY,
      (remoteValue, remote) => {
        if (!remote || !remoteValue) {
          return;
        }
        this.state = normalizeState(remoteValue);
        this.emit();
      },
    );
  }

  getState(): PilotState {
    return this.state;
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  dispose(): void {
    if (this.unsubscribeRemote) {
      this.unsubscribeRemote();
      this.unsubscribeRemote = null;
    }
    this.listeners.clear();
  }

  update(mutator: (current: PilotState) => PilotState, now = Date.now()): PilotState {
    const next = normalizeState(mutator(this.state), now);
    this.state = next;
    gmSet(STATE_STORAGE_KEY, next);
    this.emit();
    return next;
  }

  setPilotEnabled(enabled: boolean): PilotState {
    return this.update((current) => ({
      ...current,
      pilotEnabled: enabled,
    }));
  }

  setServerOverrideActive(active: boolean): PilotState {
    if (this.state.serverOverrideActive === active) {
      return this.state;
    }
    return this.update((current) => ({
      ...current,
      serverOverrideActive: active,
    }));
  }

  setMode(mode: BaseMode): PilotState {
    return this.update((current) => ({
      ...current,
      pilotEnabled: true,
      mode,
      timedOverride: {
        ...current.timedOverride,
        active: false,
      },
    }));
  }

  setFixedStatus(status: PresenceStatus, activateFixedMode = true, note = ''): PilotState {
    return this.update((current) => ({
      ...current,
      pilotEnabled: activateFixedMode ? true : current.pilotEnabled,
      mode: activateFixedMode ? 'fixed' : current.mode,
      fixedStatus: status,
      fixedNote: note.trim(),
      timedOverride: activateFixedMode
        ? { ...current.timedOverride, active: false }
        : current.timedOverride,
    }));
  }

  updateSimulation(patch: Partial<SimulationConfig>): PilotState {
    return this.update((current) => ({
      ...current,
      simulation: {
        ...current.simulation,
        ...patch,
      },
    }));
  }

  startTimedOverride(params: {
    status: PresenceStatus;
    durationMinutes: number;
    note?: string;
    macroId?: string | null;
    now?: number;
  }): PilotState {
    const now = params.now ?? Date.now();
    const durationMs = Math.max(1, Math.round(params.durationMinutes)) * 60_000;
    const returnMode: BaseMode =
      this.state.mode === 'timed' ? this.state.timedOverride.returnMode : this.state.mode;

    return this.update(
      (current) => ({
        ...current,
        pilotEnabled: true,
        mode: 'timed',
        timedOverride: {
          active: true,
          status: params.status,
          startedAt: now,
          expiresAt: now + durationMs,
          returnMode,
          macroId: params.macroId ?? null,
          note: params.note ?? '',
        },
      }),
      now,
    );
  }

  clearTimedOverride(): PilotState {
    return this.update((current) => ({
      ...current,
      mode: current.mode === 'timed' ? current.timedOverride.returnMode : current.mode,
      timedOverride: {
        ...current.timedOverride,
        active: false,
        expiresAt: 0,
        macroId: null,
        note: '',
      },
    }));
  }

  upsertMacro(macro: StatusMacro): PilotState {
    return this.update((current) => {
      const exists = current.macros.some((item) => item.id === macro.id);
      const macros = exists
        ? current.macros.map((item) => (item.id === macro.id ? macro : item))
        : [...current.macros, macro];
      return {
        ...current,
        macros,
      };
    });
  }

  deleteMacro(macroId: string): PilotState {
    return this.update((current) => ({
      ...current,
      macros: current.macros.filter((item) => item.id !== macroId),
    }));
  }

  updateSchedule(patch: Partial<ScheduleConfig>): PilotState {
    return this.update((current) => ({
      ...current,
      schedule: {
        ...current.schedule,
        ...patch,
        manualDays: {
          ...current.schedule.manualDays,
          ...(patch.manualDays ?? {}),
        },
        lunch: {
          ...current.schedule.lunch,
          ...(patch.lunch ?? {}),
        },
      },
    }));
  }

  saveSyncedWorkHours(synced: SyncedWorkHours): PilotState {
    return this.update((current) => ({
      ...current,
      schedule: {
        ...current.schedule,
        synced,
      },
    }));
  }

  updateCalendarYield(patch: Partial<CalendarYieldConfig>): PilotState {
    return this.update((current) => ({
      ...current,
      calendar: {
        ...current.calendar,
        ...patch,
      },
    }));
  }

  updateSessionGuard(patch: Partial<SessionGuardConfig>): PilotState {
    return this.update((current) => ({
      ...current,
      sessionGuard: {
        ...current.sessionGuard,
        ...patch,
      },
    }));
  }

  updateUi(patch: Partial<UiConfig>): PilotState {
    return this.update((current) => ({
      ...current,
      ui: {
        ...current.ui,
        ...patch,
        pillPosition: {
          ...current.ui.pillPosition,
          ...(patch.pillPosition ?? {}),
        },
      },
    }));
  }

  exportBackupJson(now = Date.now()): string {
    const baseMode: BaseMode =
      this.state.mode === 'timed' ? this.state.timedOverride.returnMode : this.state.mode;
    return JSON.stringify(
      {
        schema: 'teams-status-pilot-backup-v1',
        exportedAt: new Date(now).toISOString(),
        data: {
          pilotEnabled: this.state.pilotEnabled,
          mode: baseMode,
          fixedStatus: this.state.fixedStatus,
          fixedNote: this.state.fixedNote,
          simulation: this.state.simulation,
          macros: this.state.macros,
          schedule: {
            source: this.state.schedule.source,
            offHoursBehavior: this.state.schedule.offHoursBehavior,
            offHoursNote: this.state.schedule.offHoursNote,
            manualDays: this.state.schedule.manualDays,
            lunch: this.state.schedule.lunch,
          },
          calendar: this.state.calendar,
          sessionGuard: this.state.sessionGuard,
          ui: {
            autoHideOnScreenShare: this.state.ui.autoHideOnScreenShare,
            toggleShortcut: this.state.ui.toggleShortcut,
            enableMacroShortcuts: this.state.ui.enableMacroShortcuts,
            pillPosition: this.state.ui.pillPosition,
            heartbeatSeconds: this.state.ui.heartbeatSeconds,
            pinNotesWhenMessaged: this.state.ui.pinNotesWhenMessaged,
          },
        },
      },
      null,
      2,
    );
  }

  importBackupJson(
    rawJson: string,
    importMode: BackupImportMode = 'all',
    now = Date.now(),
  ): BackupImportResult {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      return {
        ok: false,
        macroCount: 0,
        error: 'Invalid JSON file - could not parse backup.',
      };
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        macroCount: 0,
        error: 'Backup payload must be a JSON object.',
      };
    }

    const envelope = parsed as Record<string, unknown>;
    const payload =
      envelope.data && typeof envelope.data === 'object' && !Array.isArray(envelope.data)
        ? (envelope.data as Record<string, unknown>)
        : envelope;

    if (!Array.isArray(payload.macros) && importMode === 'macros-only') {
      return {
        ok: false,
        macroCount: 0,
        error: 'Backup JSON does not contain a macros array.',
      };
    }

    if (importMode === 'macros-only') {
      const normalized = normalizeState(
        { ...this.state, macros: payload.macros as StatusMacro[] },
        now,
      );
      this.state = normalized;
      gmSet(STATE_STORAGE_KEY, normalized);
      this.emit();
      return {
        ok: true,
        macroCount: normalized.macros.length,
        error: null,
      };
    }

    const hasRecognizedFields =
      Array.isArray(payload.macros) ||
      typeof payload.simulation === 'object' ||
      typeof payload.schedule === 'object' ||
      typeof payload.mode === 'string';
    if (!hasRecognizedFields) {
      return {
        ok: false,
        macroCount: 0,
        error: 'Unrecognized backup format for Teams Status Pilot.',
      };
    }

    const incoming = payload as Partial<PilotState>;
    const preservedOverride = this.state.serverOverrideActive;
    const merged: Partial<PilotState> = {
      ...this.state,
      ...incoming,
      serverOverrideActive: preservedOverride,
      simulation: {
        ...this.state.simulation,
        ...(incoming.simulation ?? {}),
      },
      schedule: {
        ...this.state.schedule,
        ...(incoming.schedule ?? {}),
        manualDays: {
          ...this.state.schedule.manualDays,
          ...(incoming.schedule?.manualDays ?? {}),
        },
        synced: this.state.schedule.synced,
        lunch: {
          ...this.state.schedule.lunch,
          ...(incoming.schedule?.lunch ?? {}),
        },
      },
      calendar: {
        ...this.state.calendar,
        ...(incoming.calendar ?? {}),
      },
      sessionGuard: {
        ...this.state.sessionGuard,
        ...(incoming.sessionGuard ?? {}),
      },
      ui: {
        ...this.state.ui,
        ...(incoming.ui ?? {}),
        pillPosition: {
          ...this.state.ui.pillPosition,
          ...(incoming.ui?.pillPosition ?? {}),
        },
      },
    };

    const next = normalizeState(merged, now);
    this.state = next;
    gmSet(STATE_STORAGE_KEY, next);
    this.emit();

    return {
      ok: true,
      macroCount: next.macros.length,
      error: null,
    };
  }

  resetToDefaults(): PilotState {
    const fresh = createDefaultState();
    fresh.serverOverrideActive = this.state.serverOverrideActive;
    this.state = fresh;
    gmSet(STATE_STORAGE_KEY, fresh);
    this.emit();
    return fresh;
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }
}

export function getSessionDiagnostics(): SessionDiagnosticEntry[] {
  const entries = gmGet<SessionDiagnosticEntry[]>(DIAGNOSTICS_STORAGE_KEY, []);
  return Array.isArray(entries) ? entries : [];
}

export function recordSessionDiagnostic(entry: SessionDiagnosticEntry): SessionDiagnosticEntry[] {
  const existing = getSessionDiagnostics();
  const updated = [...existing, entry].slice(-MAX_DIAGNOSTIC_ENTRIES);
  gmSet(DIAGNOSTICS_STORAGE_KEY, updated);
  return updated;
}

export function clearSessionDiagnostics(): void {
  gmDelete(DIAGNOSTICS_STORAGE_KEY);
}

export function getPresenceActivityLog(): PresenceActivityEntry[] {
  const entries = gmGet<PresenceActivityEntry[]>(ACTIVITY_LOG_STORAGE_KEY, []);
  return Array.isArray(entries) ? entries : [];
}

export function recordPresenceActivity(entry: PresenceActivityEntry): PresenceActivityEntry[] {
  const existing = getPresenceActivityLog();
  const last = existing[existing.length - 1];
  if (
    last &&
    last.kind === entry.kind &&
    last.status === entry.status &&
    last.summary === entry.summary &&
    Math.abs(entry.timestamp - last.timestamp) < 5_000
  ) {
    return existing;
  }
  const updated = [...existing, entry].slice(-MAX_ACTIVITY_LOG_ENTRIES);
  gmSet(ACTIVITY_LOG_STORAGE_KEY, updated);
  return updated;
}

export function clearPresenceActivityLog(): void {
  gmDelete(ACTIVITY_LOG_STORAGE_KEY);
}

let singletonStore: PilotStore | null = null;

export function getPilotStore(): PilotStore {
  if (!singletonStore) {
    singletonStore = new PilotStore();
  }
  return singletonStore;
}
