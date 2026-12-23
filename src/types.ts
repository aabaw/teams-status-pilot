export type PresenceStatus =
  'Available' | 'Busy' | 'DoNotDisturb' | 'BeRightBack' | 'Away' | 'Offline';

export interface PresenceMetadata {
  label: string;
  shortLabel: string;
  color: string;
}

export const PRESENCE_STATUSES: readonly PresenceStatus[] = [
  'Available',
  'Busy',
  'DoNotDisturb',
  'BeRightBack',
  'Away',
  'Offline',
] as const;

export const PRESENCE_META: Record<PresenceStatus, PresenceMetadata> = {
  Available: {
    label: 'Available',
    shortLabel: 'Available',
    color: '#13a10e',
  },
  Busy: {
    label: 'Busy',
    shortLabel: 'Busy',
    color: '#c50f1f',
  },
  DoNotDisturb: {
    label: 'Do not disturb',
    shortLabel: 'DND',
    color: '#c50f1f',
  },
  BeRightBack: {
    label: 'Be right back',
    shortLabel: 'BRB',
    color: '#eaa300',
  },
  Away: {
    label: 'Appear away',
    shortLabel: 'Away',
    color: '#eaa300',
  },
  Offline: {
    label: 'Appear offline',
    shortLabel: 'Offline',
    color: '#8a8886',
  },
};

export type BaseMode = 'off' | 'fixed' | 'simulation';
export type PilotMode = BaseMode | 'timed';

export interface SimulationConfig {
  availablePercent: number;
  minBreakMinutes: number;
  maxBreakMinutes: number;
  smartInputYield: boolean;
  pauseDuringCalls: boolean;
}

export type SimulationBucketState = 'Available' | 'Away' | 'untracked';

export interface SimulationMeterSnapshot {
  targetPercent: number;
  rollingPercent: number;
  buckets: readonly SimulationBucketState[];
}

export interface TimedOverrideState {
  active: boolean;
  status: PresenceStatus;
  startedAt: number;
  expiresAt: number;
  returnMode: BaseMode;
  macroId: string | null;
  note: string;
}

export interface StatusMacro {
  id: string;
  label: string;
  status: PresenceStatus;
  durationMinutes: number;
  note: string;
  shortcut?: string;
}

export type DayOfWeek = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface DaySchedule {
  enabled: boolean;
  startTime: string;
  endTime: string;
}

export type ScheduleSource = 'disabled' | 'teams-sync' | 'manual';
export type OffHoursBehavior = 'native' | 'offline' | 'away';

export interface LunchConfig {
  enabled: boolean;
  startTime: string;
  endTime: string;
  jitterMinutes: number;
  status: 'Away' | 'BeRightBack';
  note?: string;
}

export interface SyncedWorkHours {
  lastSyncedAt: number | null;
  timeZone: string | null;
  sourceEndpoint: string | null;
  days: Record<DayOfWeek, DaySchedule>;
}

export interface ScheduleConfig {
  source: ScheduleSource;
  offHoursBehavior: OffHoursBehavior;
  offHoursNote: string;
  manualDays: Record<DayOfWeek, DaySchedule>;
  synced: SyncedWorkHours;
  lunch: LunchConfig;
}

export type CalendarBusyState = 'free' | 'tentative' | 'busy' | 'oof' | 'workingElsewhere';

export interface CalendarEventWindow {
  id: string;
  subject: string;
  startMs: number;
  endMs: number;
  showAs: CalendarBusyState;
  isAllDay: boolean;
  isCancelled: boolean;
}

export interface CalendarYieldConfig {
  autoYieldInMeetings: boolean;
  includeTentative: boolean;
  includeAllDayBusy: boolean;
  pollMinutes: number;
}

export interface SessionGuardConfig {
  autoRecoverSession: boolean;
  captureDiagnostics: boolean;
  preferredAccountHint: string;
  maxAutoRetriesPerHour: number;
}

export type SessionDiagnosticEvent =
  | 'http-401'
  | 'timeout-dialog-detected'
  | 'auto-click-triggered'
  | 'auth-storm-detected'
  | 'auth-storm-reload'
  | 'auth-storm-recovered'
  | 'deferred-during-call'
  | 'deferred-recovery-resumed'
  | 'entra-account-tile'
  | 'entra-kmsi-confirmed'
  | 'loop-guard-paused';

export interface SessionDiagnosticEntry {
  timestamp: number;
  host: string;
  event: SessionDiagnosticEvent;
  summary: string;
  sanitizedHtml?: string;
}

export type PresenceActivityKind =
  | 'status-pushed'
  | 'status-reset'
  | 'note-updated'
  | 'wake-recovery'
  | 'calendar-yield'
  | 'api-error';

export interface PresenceActivityEntry {
  timestamp: number;
  kind: PresenceActivityKind;
  summary: string;
  status: PresenceStatus | null;
}

export type CornerAnchor = 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';
export type PilotTab = 'status' | 'macros' | 'schedule' | 'settings';

export interface PillPosition {
  corner: CornerAnchor;
  offsetX: number;
  offsetY: number;
}

export interface UiConfig {
  autoHideOnScreenShare: boolean;
  toggleShortcut: string;
  enableMacroShortcuts: boolean;
  hidden: boolean;
  minimized: boolean;
  activeTab: PilotTab;
  pillPosition: PillPosition;
  heartbeatSeconds: number;
  pinNotesWhenMessaged: boolean;
}

export interface PilotState {
  schemaVersion: number;
  pilotEnabled: boolean;
  serverOverrideActive: boolean;
  mode: PilotMode;
  fixedStatus: PresenceStatus;
  fixedNote: string;
  simulation: SimulationConfig;
  timedOverride: TimedOverrideState;
  macros: StatusMacro[];
  schedule: ScheduleConfig;
  calendar: CalendarYieldConfig;
  sessionGuard: SessionGuardConfig;
  ui: UiConfig;
}

export interface RuntimeTelemetry {
  tokenCaptured: boolean;
  inActiveCall: boolean;
  inCalendarMeeting: boolean;
  calendarMeetingSubject: string | null;
  screenSharing: boolean;
  scheduleDormant: boolean;
  inLunchWindow: boolean;
  effectiveStatus: PresenceStatus | null;
  nextTransitionAt: number | null;
  lastPushAt: number | null;
  lastError: string | null;
}
