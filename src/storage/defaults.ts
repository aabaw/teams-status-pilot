import type { DayOfWeek, DaySchedule, PilotState, StatusMacro } from '../types';

export const SCHEMA_VERSION = 1;

export function createDefaultWeekSchedule(): Record<DayOfWeek, DaySchedule> {
  return {
    0: { enabled: false, startTime: '09:00', endTime: '18:00' },
    1: { enabled: true, startTime: '09:00', endTime: '18:00' },
    2: { enabled: true, startTime: '09:00', endTime: '18:00' },
    3: { enabled: true, startTime: '09:00', endTime: '18:00' },
    4: { enabled: true, startTime: '09:00', endTime: '18:00' },
    5: { enabled: true, startTime: '09:00', endTime: '18:00' },
    6: { enabled: false, startTime: '09:00', endTime: '18:00' },
  };
}

export function createDefaultMacros(): StatusMacro[] {
  return [
    {
      id: 'focus-block',
      label: 'Focus Block',
      status: 'DoNotDisturb',
      durationMinutes: 60,
      note: 'Heads down focusing - ping if urgent',
    },
    {
      id: 'quick-break',
      label: 'Quick Break',
      status: 'BeRightBack',
      durationMinutes: 15,
      note: '',
    },
    {
      id: 'heads-down',
      label: 'Heads Down',
      status: 'Busy',
      durationMinutes: 45,
      note: '',
    },
    {
      id: 'lunch-break',
      label: 'Lunch Break',
      status: 'Away',
      durationMinutes: 60,
      note: 'Out for lunch',
    },
  ];
}

export function createDefaultState(): PilotState {
  return {
    schemaVersion: SCHEMA_VERSION,
    pilotEnabled: true,
    serverOverrideActive: false,
    mode: 'off',
    fixedStatus: 'Available',
    fixedNote: '',
    simulation: {
      availablePercent: 80,
      minBreakMinutes: 3,
      maxBreakMinutes: 12,
      smartInputYield: true,
      pauseDuringCalls: true,
    },
    timedOverride: {
      active: false,
      status: 'Busy',
      startedAt: 0,
      expiresAt: 0,
      returnMode: 'off',
      macroId: null,
      note: '',
    },
    macros: createDefaultMacros(),
    schedule: {
      source: 'disabled',
      offHoursBehavior: 'native',
      manualDays: createDefaultWeekSchedule(),
      synced: {
        lastSyncedAt: null,
        timeZone: null,
        sourceEndpoint: null,
        days: createDefaultWeekSchedule(),
      },
      lunch: {
        enabled: false,
        startTime: '12:30',
        endTime: '13:30',
        jitterMinutes: 10,
        status: 'Away',
      },
    },
    sessionGuard: {
      autoRecoverSession: true,
      captureDiagnostics: true,
      preferredAccountHint: '',
      maxAutoRetriesPerHour: 3,
    },
    ui: {
      autoHideOnScreenShare: true,
      toggleShortcut: 'Alt+Shift+P',
      hidden: false,
      minimized: true,
      activeTab: 'status',
      pillPosition: {
        corner: 'bottom-right',
        offsetX: 20,
        offsetY: 20,
      },
      heartbeatSeconds: 45,
      pinNotesWhenMessaged: true,
    },
  };
}
