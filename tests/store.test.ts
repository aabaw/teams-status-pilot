import { beforeEach, describe, expect, it } from 'vitest';
import { resetMemoryStoreForTests } from '../src/storage/gmBridge';
import {
  clearSessionDiagnostics,
  getSessionDiagnostics,
  MAX_DIAGNOSTIC_ENTRIES,
  PilotStore,
  recordSessionDiagnostic,
} from '../src/storage/store';

describe('PilotStore', () => {
  beforeEach(() => {
    resetMemoryStoreForTests();
  });

  it('initializes with safe defaults and starter macros', () => {
    const store = new PilotStore();
    const state = store.getState();

    expect(state.mode).toBe('off');
    expect(state.fixedStatus).toBe('Available');
    expect(state.simulation.availablePercent).toBe(80);
    expect(state.macros.length).toBe(4);
    expect(state.schedule.manualDays[1].enabled).toBe(true);
    expect(state.schedule.manualDays[0].enabled).toBe(false);
  });

  it('clamps simulation availability percentage between 10 and 95', () => {
    const store = new PilotStore();

    store.updateSimulation({ availablePercent: 99 });
    expect(store.getState().simulation.availablePercent).toBe(95);

    store.updateSimulation({ availablePercent: 2 });
    expect(store.getState().simulation.availablePercent).toBe(10);
  });

  it('manages timed overrides and restores previous base mode when cleared', () => {
    const store = new PilotStore();
    store.setMode('simulation');

    const start = 1_700_000_000_000;
    store.startTimedOverride({
      status: 'DoNotDisturb',
      durationMinutes: 30,
      note: 'Deep work',
      macroId: 'focus-block',
      now: start,
    });

    const active = store.getState();
    expect(active.mode).toBe('timed');
    expect(active.timedOverride.active).toBe(true);
    expect(active.timedOverride.status).toBe('DoNotDisturb');
    expect(active.timedOverride.expiresAt).toBe(start + 30 * 60_000);
    expect(active.timedOverride.returnMode).toBe('simulation');

    store.clearTimedOverride();
    expect(store.getState().mode).toBe('simulation');
    expect(store.getState().timedOverride.active).toBe(false);
  });

  it('supports adding, updating, and deleting custom macros', () => {
    const store = new PilotStore();

    store.upsertMacro({
      id: 'coffee-run',
      label: 'Coffee Run',
      status: 'BeRightBack',
      durationMinutes: 10,
      note: 'Grabbing coffee',
    });
    expect(store.getState().macros.some((m) => m.id === 'coffee-run')).toBe(true);

    store.upsertMacro({
      id: 'coffee-run',
      label: 'Espresso Run',
      status: 'BeRightBack',
      durationMinutes: 12,
      note: 'Grabbing espresso',
    });
    const updated = store.getState().macros.find((m) => m.id === 'coffee-run');
    expect(updated?.label).toBe('Espresso Run');
    expect(updated?.durationMinutes).toBe(12);

    store.deleteMacro('coffee-run');
    expect(store.getState().macros.some((m) => m.id === 'coffee-run')).toBe(false);
  });

  it('caps session diagnostics ring buffer at MAX_DIAGNOSTIC_ENTRIES', () => {
    for (let i = 0; i < MAX_DIAGNOSTIC_ENTRIES + 5; i++) {
      recordSessionDiagnostic({
        timestamp: 1_700_000_000_000 + i,
        host: 'teams.cloud.microsoft',
        event: 'timeout-dialog-detected',
        summary: `Event #${i}`,
      });
    }

    const logs = getSessionDiagnostics();
    expect(logs.length).toBe(MAX_DIAGNOSTIC_ENTRIES);
    expect(logs[0]?.summary).toBe('Event #5');

    clearSessionDiagnostics();
    expect(getSessionDiagnostics().length).toBe(0);
  });

  it('sanitizes NaN timed durations and rejects malformed backup payloads', () => {
    const store = new PilotStore();
    const start = 1_700_000_000_000;
    store.startTimedOverride({
      status: 'Busy',
      durationMinutes: Number.NaN,
      now: start,
    });
    expect(store.getState().timedOverride.expiresAt).toBe(start + 30 * 60_000);

    expect(store.importBackupJson('{"simulation":null}').ok).toBe(false);
    expect(store.importBackupJson('{"schedule":[]}').ok).toBe(false);
  });
});
