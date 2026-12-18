import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HumanSimulator } from '../src/engine/humanSimulator';
import { computeDailyLunchWindowMinutes, evaluateSchedule } from '../src/engine/scheduleGuard';
import { PilotEngine } from '../src/engine/stateMachine';
import { installIdleDetectorKeepAlive, pulsePageActivity } from '../src/engine/workerTimer';
import { createDefaultState } from '../src/storage/defaults';
import { resetMemoryStoreForTests } from '../src/storage/gmBridge';
import { PilotStore } from '../src/storage/store';
import type { PresenceStatus, SimulationConfig } from '../src/types';

function createSeededRandom(seed = 42): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

describe('HumanSimulator', () => {
  const baseSimConfig: SimulationConfig = {
    availablePercent: 75,
    minBreakMinutes: 4,
    maxBreakMinutes: 10,
    smartInputYield: true,
    pauseDuringCalls: true,
  };

  it('converges near the target availability ratio across a multi-hour run', () => {
    const sim = new HumanSimulator(createSeededRandom(12345));
    const start = 1_750_000_000_000;
    const totalMinutes = 8 * 60;
    let availableMinutes = 0;

    for (let m = 0; m < totalMinutes; m++) {
      const snap = sim.evaluate(start + m * 60_000, baseSimConfig);
      if (snap.status === 'Available') {
        availableMinutes += 1;
      }
    }

    const achievedPercent = (availableMinutes / totalMinutes) * 100;
    expect(achievedPercent).toBeGreaterThan(67);
    expect(achievedPercent).toBeLessThan(83);
  });

  it('snaps back from Away to Available immediately when Smart Input Yield triggers', () => {
    const sim = new HumanSimulator(() => 0.5);
    const t0 = 1_750_000_000_000;

    const first = sim.evaluate(t0, baseSimConfig);
    expect(first.status).toBe('Available');

    // Advance past the first Available block so simulator enters an Away break
    const awaySnap = sim.evaluate(first.nextTransitionAt + 1_000, baseSimConfig);
    expect(awaySnap.status).toBe('Away');

    const yielded = sim.notifyUserActivity(first.nextTransitionAt + 30_000, baseSimConfig);
    expect(yielded).toBe(true);

    const afterInput = sim.evaluate(first.nextTransitionAt + 31_000, baseSimConfig);
    expect(afterInput.status).toBe('Available');
  });
});

describe('scheduleGuard', () => {
  it('marks work hours active inside configured weekdays and dormant outside', () => {
    const schedule = createDefaultState().schedule;
    schedule.source = 'manual';

    // Wednesday 10:15 local time
    const wedMorning = new Date(2026, 11, 16, 10, 15, 0);
    const activeEval = evaluateSchedule(schedule, wedMorning);
    expect(activeEval.active).toBe(true);
    expect(activeEval.inLunch).toBe(false);

    // Wednesday 21:30 local time
    const wedNight = new Date(2026, 11, 16, 21, 30, 0);
    expect(evaluateSchedule(schedule, wedNight).active).toBe(false);

    // Sunday 11:00 local time
    const sunMorning = new Date(2026, 11, 20, 11, 0, 0);
    expect(evaluateSchedule(schedule, sunMorning).active).toBe(false);
  });

  it('applies deterministic per-day lunch jitter and activates configured lunch status', () => {
    const dayA1 = computeDailyLunchWindowMinutes('2026-12-17', '12:30', '13:30', 10);
    const dayA2 = computeDailyLunchWindowMinutes('2026-12-17', '12:30', '13:30', 10);
    expect(dayA1).toEqual(dayA2);
    expect(dayA1.startMinutes).toBeGreaterThanOrEqual(12 * 60 + 20);
    expect(dayA1.startMinutes).toBeLessThanOrEqual(12 * 60 + 40);

    const schedule = createDefaultState().schedule;
    schedule.source = 'manual';
    schedule.lunch = {
      enabled: true,
      startTime: '12:30',
      endTime: '13:30',
      jitterMinutes: 0,
      status: 'BeRightBack',
    };

    const thuLunch = new Date(2026, 11, 17, 12, 45, 0);
    const lunchEval = evaluateSchedule(schedule, thuLunch);
    expect(lunchEval.active).toBe(true);
    expect(lunchEval.inLunch).toBe(true);
    expect(lunchEval.lunchStatus).toBe('BeRightBack');
  });
});

describe('PilotEngine stateMachine', () => {
  beforeEach(() => {
    resetMemoryStoreForTests();
  });

  it('pushes fixed status, runs timed override, and restores mode on expiry', async () => {
    let clock = new Date(2026, 11, 17, 10, 0, 0).getTime();
    const pushed: PresenceStatus[] = [];
    const notes: Array<{ msg: string; exp: number | null }> = [];

    const store = new PilotStore();
    const engine = new PilotEngine(store, {
      now: () => clock,
      hasPresenceToken: () => true,
      pushPresence: vi.fn(async (status: PresenceStatus) => {
        pushed.push(status);
        return { ok: true, httpStatus: 200, error: null };
      }),
      publishNote: vi.fn(async (msg: string, exp: number | null) => {
        notes.push({ msg, exp });
        return { ok: true, httpStatus: 200, error: null };
      }),
    });

    store.setFixedStatus('Available');
    await engine.tick(true);
    expect(pushed).toEqual(['Available']);
    expect(engine.shouldForceActiveReport()).toBe(true);

    // Start a 15-minute DND override with a custom status note
    store.startTimedOverride({
      status: 'DoNotDisturb',
      durationMinutes: 15,
      note: 'Deep focus',
      now: clock,
    });
    await engine.tick(true);
    expect(pushed).toEqual(['Available', 'DoNotDisturb']);
    expect(notes.length).toBe(1);
    expect(notes[0]?.msg).toBe('Deep focus');
    expect(engine.shouldForceActiveReport()).toBe(true);

    // Advance clock past the 15-minute expiry -> note clears and Available restores
    clock += 16 * 60_000;
    await engine.tick(false);
    expect(store.getState().mode).toBe('fixed');
    expect(notes.length).toBe(2);
    expect(notes[1]?.msg).toBe('');
    expect(pushed[pushed.length - 1]).toBe('Available');
  });

  it('pauses simulation status pushes during active calls and outside work hours', async () => {
    let clock = new Date(2026, 11, 17, 10, 0, 0).getTime();
    const pushed: PresenceStatus[] = [];

    const store = new PilotStore();
    store.updateSchedule({ source: 'manual' });
    store.setMode('simulation');

    const engine = new PilotEngine(store, {
      now: () => clock,
      hasPresenceToken: () => true,
      pushPresence: vi.fn(async (status: PresenceStatus) => {
        pushed.push(status);
        return { ok: true, httpStatus: 200, error: null };
      }),
    });

    await engine.tick(true);
    expect(pushed.length).toBe(1);
    expect(engine.getTelemetry().effectiveStatus).toBe('Available');

    // Simulate entering a real Teams call
    engine.notifyCallActivity(true);
    await engine.tick(true);
    expect(engine.getTelemetry().effectiveStatus).toBeNull();

    // End call, then jump to 22:00 (outside 09:00-18:00 work hours)
    engine.notifyCallActivity(false);
    clock = new Date(2026, 11, 17, 22, 0, 0).getTime();
    await engine.tick(true);
    expect(engine.getTelemetry().scheduleDormant).toBe(true);
    expect(engine.getTelemetry().effectiveStatus).toBeNull();
  });

  it('coalesces state changes that arrive while a network push is in flight', async () => {
    const clock = new Date(2026, 11, 17, 10, 0, 0).getTime();
    const pushed: PresenceStatus[] = [];
    const gate: { release: (() => void) | null } = { release: null };

    const store = new PilotStore();
    store.setFixedStatus('Available');

    const engine = new PilotEngine(store, {
      now: () => clock,
      hasPresenceToken: () => true,
      pushPresence: vi.fn(async (status: PresenceStatus) => {
        if (status === 'Available' && pushed.length === 0) {
          await new Promise<void>((resolve) => {
            gate.release = resolve;
          });
        }
        pushed.push(status);
        return { ok: true, httpStatus: 200, error: null };
      }),
    });

    const firstTick = engine.tick(true);
    store.setFixedStatus('Busy');
    const secondTick = engine.tick(true);

    gate.release?.();
    await Promise.all([firstTick, secondTick]);

    expect(pushed).toEqual(['Available', 'Busy']);
    expect(engine.getTelemetry().effectiveStatus).toBe('Busy');
  });
  it('re-checks token validity per tick and resets forced status when turned off', async () => {
    const clock = new Date(2026, 11, 17, 11, 0, 0).getTime();
    let tokenValid = true;
    let hasTokenCalls = 0;
    let resetCalls = 0;
    const notes: string[] = [];

    const store = new PilotStore();
    const engine = new PilotEngine(store, {
      now: () => clock,
      hasPresenceToken: () => {
        hasTokenCalls += 1;
        return tokenValid;
      },
      pushPresence: vi.fn(async () => ({ ok: true, httpStatus: 200, error: null })),
      resetPresence: vi.fn(async () => {
        resetCalls += 1;
        return { ok: true, httpStatus: 200, error: null };
      }),
      publishNote: vi.fn(async (msg: string) => {
        notes.push(msg);
        return { ok: true, httpStatus: 200, error: null };
      }),
    });

    store.setFixedStatus('DoNotDisturb', true, 'Heads down');
    await engine.tick(true);
    expect(engine.getTelemetry().tokenCaptured).toBe(true);
    expect(notes).toEqual(['Heads down']);

    // Simulate token expiring after 1 hour: engine must call hasPresenceToken again
    tokenValid = false;
    const callsBeforeExpiryTick = hasTokenCalls;
    await engine.tick(false);
    expect(hasTokenCalls).toBeGreaterThan(callsBeforeExpiryTick);
    expect(engine.getTelemetry().tokenCaptured).toBe(false);

    // Token refreshes, then user turns Pilot Off -> clears note and resets forced lock
    tokenValid = true;
    store.setMode('off');
    await engine.tick(true);
    expect(notes).toEqual(['Heads down', '']);
    expect(resetCalls).toBe(1);
  });
  it('supports release, offline, and away behaviors during off-hours', async () => {
    const nightClock = new Date(2026, 11, 17, 22, 0, 0).getTime();
    const pushed: PresenceStatus[] = [];
    let resets = 0;

    const store = new PilotStore();
    store.updateSchedule({ source: 'manual', offHoursBehavior: 'offline' });
    store.setMode('simulation');

    const engine = new PilotEngine(store, {
      now: () => nightClock,
      hasPresenceToken: () => true,
      pushPresence: vi.fn(async (status: PresenceStatus) => {
        pushed.push(status);
        return { ok: true, httpStatus: 200, error: null };
      }),
      resetPresence: vi.fn(async () => {
        resets += 1;
        return { ok: true, httpStatus: 200, error: null };
      }),
    });

    await engine.tick(true);
    expect(engine.getTelemetry().scheduleDormant).toBe(true);
    expect(engine.getTelemetry().effectiveStatus).toBe('Offline');
    expect(pushed).toEqual(['Offline']);

    store.updateSchedule({ offHoursBehavior: 'away' });
    await engine.tick(true);
    expect(engine.getTelemetry().effectiveStatus).toBe('Away');
    expect(pushed).toEqual(['Offline', 'Away']);

    store.updateSchedule({ offHoursBehavior: 'native' });
    await engine.tick(true);
    expect(engine.getTelemetry().effectiveStatus).toBeNull();
    expect(resets).toBe(1);
  });
  it('runs schedule in Native daytime mode and resets on return or master off', async () => {
    const nightClock = new Date(2026, 11, 17, 22, 0, 0).getTime();
    const dayClock = new Date(2026, 11, 18, 10, 0, 0).getTime();
    let now = nightClock;
    const pushed: PresenceStatus[] = [];
    let resets = 0;

    const store = new PilotStore();
    store.updateSchedule({ source: 'manual', offHoursBehavior: 'offline' });
    store.setMode('off');

    const engine = new PilotEngine(store, {
      now: () => now,
      hasPresenceToken: () => true,
      pushPresence: vi.fn(async (status: PresenceStatus) => {
        pushed.push(status);
        return { ok: true, httpStatus: 200, error: null };
      }),
      resetPresence: vi.fn(async () => {
        resets += 1;
        return { ok: true, httpStatus: 200, error: null };
      }),
    });

    // At 22:00 in Native daytime mode, schedule still enforces Appear offline
    await engine.tick(true);
    expect(engine.getTelemetry().scheduleDormant).toBe(true);
    expect(engine.getTelemetry().effectiveStatus).toBe('Offline');
    expect(pushed).toEqual(['Offline']);
    expect(store.getState().serverOverrideActive).toBe(true);

    // Switching off-hours dropdown from Offline -> Native (idle) immediately resets status
    store.updateSchedule({ offHoursBehavior: 'native' });
    await engine.tick(true);
    expect(resets).toBe(1);
    expect(engine.getTelemetry().effectiveStatus).toBeNull();
    expect(store.getState().serverOverrideActive).toBe(false);

    // Re-enable Offline at night, then advance clock to 10:00 workday -> releases back to Native
    store.updateSchedule({ offHoursBehavior: 'offline' });
    await engine.tick(true);
    expect(pushed).toEqual(['Offline', 'Offline']);

    now = dayClock;
    await engine.tick(false);
    expect(engine.getTelemetry().scheduleDormant).toBe(false);
    expect(engine.getTelemetry().effectiveStatus).toBeNull();
    expect(resets).toBe(2);

    // Lock Fixed Busy, then turn Master Pilot Active off -> releases override immediately
    store.setFixedStatus('Busy', true);
    await engine.tick(true);
    expect(pushed).toEqual(['Offline', 'Offline', 'Busy']);

    store.setPilotEnabled(false);
    await engine.tick(true);
    expect(resets).toBe(3);
    expect(engine.getTelemetry().effectiveStatus).toBeNull();
  });
});

describe('Idle keep-alive helpers', () => {
  it('protects Busy and DND from idle Away transitions and pulses activity', async () => {
    let clock = new Date(2026, 11, 18, 10, 0, 0).getTime();
    let pulses = 0;

    const store = new PilotStore();
    const engine = new PilotEngine(store, {
      now: () => clock,
      hasPresenceToken: () => true,
      pulseActivity: () => {
        pulses += 1;
      },
      pushPresence: vi.fn(async () => ({ ok: true, httpStatus: 200, error: null })),
      resetPresence: vi.fn(async () => ({ ok: true, httpStatus: 200, error: null })),
    });

    store.setFixedStatus('Busy', true);
    await engine.tick(true);
    expect(engine.shouldForceActiveReport()).toBe(true);
    expect(pulses).toBe(1);

    clock += 30_000;
    await engine.tick(false);
    expect(pulses).toBe(2);

    store.setFixedStatus('Away', true);
    await engine.tick(true);
    expect(engine.shouldForceActiveReport()).toBe(false);
  });

  it('masks IdleDetector idle states while active keep-alive is enabled', () => {
    let keepActive = true;
    class MockIdleDetector extends EventTarget {
      get userState(): 'active' | 'idle' {
        return 'idle';
      }
      get screenState(): 'locked' | 'unlocked' {
        return 'locked';
      }
    }

    installIdleDetectorKeepAlive(() => keepActive, { IdleDetector: MockIdleDetector });
    const detector = new MockIdleDetector();
    let changeEvents = 0;
    detector.addEventListener('change', () => {
      changeEvents += 1;
    });

    expect(detector.userState).toBe('active');
    expect(detector.screenState).toBe('unlocked');
    detector.dispatchEvent(new Event('change'));
    expect(changeEvents).toBe(0);

    keepActive = false;
    expect(detector.userState).toBe('idle');
    detector.dispatchEvent(new Event('change'));
    expect(changeEvents).toBe(1);

    expect(pulsePageActivity(null)).toBe(false);
  });

  it('recovers from sleep gaps, publishes lunch/off-hours notes, and yields to calendar', async () => {
    let clock = new Date(2026, 11, 18, 10, 0, 0).getTime();
    const pushed: PresenceStatus[] = [];
    const notes: Array<{ msg: string; exp: number | null }> = [];
    let revalidated = 0;

    const store = new PilotStore();
    store.updateSchedule({
      source: 'manual',
      offHoursBehavior: 'offline',
      offHoursNote: 'Offline until 09:00',
      lunch: {
        enabled: true,
        startTime: '12:30',
        endTime: '13:30',
        jitterMinutes: 0,
        status: 'Away',
        note: 'Out for lunch',
      },
    });
    store.updateCalendarYield({ autoYieldInMeetings: true, includeTentative: false });
    store.setFixedStatus('Busy', true);

    const engine = new PilotEngine(store, {
      now: () => clock,
      hasPresenceToken: () => true,
      revalidateToken: () => {
        revalidated += 1;
        return true;
      },
      pushPresence: vi.fn(async (status: PresenceStatus) => {
        pushed.push(status);
        return { ok: true, httpStatus: 200, error: null };
      }),
      publishNote: vi.fn(async (msg: string, exp: number | null) => {
        notes.push({ msg, exp });
        return { ok: true, httpStatus: 200, error: null };
      }),
    });

    await engine.tick(true);
    expect(pushed).toEqual(['Busy']);

    // Simulate laptop sleep/suspend gap of 10 minutes
    clock += 10 * 60_000;
    await engine.tick(false);
    expect(revalidated).toBe(1);
    expect(pushed.length).toBe(2);

    // Calendar meeting starts -> yields to native Teams
    engine.notifyCalendarPayload({
      value: [
        {
          id: 'm-1',
          subject: 'Design Review',
          start: { dateTime: new Date(clock - 60_000).toISOString(), timeZone: 'UTC' },
          end: { dateTime: new Date(clock + 30 * 60_000).toISOString(), timeZone: 'UTC' },
          showAs: 'busy',
        },
      ],
    });
    await engine.tick(true);
    expect(engine.getTelemetry().inCalendarMeeting).toBe(true);
    expect(engine.getTelemetry().effectiveStatus).toBeNull();

    // Lunch window publishes lunch note
    clock = new Date(2026, 11, 18, 12, 45, 0).getTime();
    await engine.tick(true);
    expect(notes.some((n) => n.msg === 'Out for lunch')).toBe(true);

    // Off-hours publishes off-hours note
    clock = new Date(2026, 11, 18, 22, 0, 0).getTime();
    await engine.tick(true);
    expect(notes.some((n) => n.msg === 'Offline until 09:00')).toBe(true);

    // Backup export/import roundtrip & activity mini-log
    const { clearPresenceActivityLog, getPresenceActivityLog } = await import(
      '../src/storage/store'
    );
    clearPresenceActivityLog();
    const backup = store.exportBackupJson(clock);
    const importRes = store.importBackupJson(backup, 'all', clock);
    expect(importRes.ok).toBe(true);
    expect(getPresenceActivityLog().length).toBe(0);
  });

  it('uses drift-only pushes with hidden-tab Available fallback and error backoff', async () => {
    let clock = new Date(2026, 11, 18, 10, 0, 0).getTime();
    let docHidden = false;
    let shouldFail = false;
    const pushed: PresenceStatus[] = [];

    const store = new PilotStore();
    store.updateUi({ heartbeatSeconds: 180 });
    store.setFixedStatus('Busy', true);

    const engine = new PilotEngine(store, {
      now: () => clock,
      hasPresenceToken: () => true,
      isDocumentHidden: () => docHidden,
      pushPresence: vi.fn(async (status: PresenceStatus) => {
        pushed.push(status);
        if (shouldFail) {
          return { ok: false, httpStatus: 500, error: 'HTTP 500' };
        }
        return { ok: true, httpStatus: 200, error: null };
      }),
    });

    // Fixed Busy pushes once, then stays silent for 5 minutes (ticks every 10s to avoid wake gap)
    await engine.tick(true);
    expect(pushed).toEqual(['Busy']);
    for (let i = 0; i < 30; i++) {
      clock += 10_000;
      await engine.tick(false);
    }
    expect(pushed.length).toBe(1);

    // Observed external drift > 10s later triggers restoring push
    engine.notifyObservedOwnPresence('Away');
    await engine.tick(false);
    expect(pushed).toEqual(['Busy', 'Busy']);

    // Visible Available stays silent across 5 minutes
    store.setFixedStatus('Available', true);
    await engine.tick(true);
    expect(pushed.length).toBe(3);
    for (let i = 0; i < 30; i++) {
      clock += 10_000;
      await engine.tick(false);
    }
    expect(pushed.length).toBe(3);

    // Hidden tab triggers fallback push once heartbeatSeconds (180s) elapses
    docHidden = true;
    clock += 10_000;
    await engine.tick(false);
    expect(pushed.length).toBe(4);

    // Failed push backs off for 30s instead of retrying every 5s
    shouldFail = true;
    store.setFixedStatus('DoNotDisturb', true);
    await engine.tick(true);
    expect(pushed.length).toBe(5);
    clock += 10_000;
    await engine.tick(false);
    expect(pushed.length).toBe(5);
    clock += 25_000;
    await engine.tick(false);
    expect(pushed.length).toBe(6);
  });

  it('clears cached calendar meetings when authoritative empty list is set', async () => {
    const clock = new Date(2026, 11, 18, 10, 30, 0).getTime();
    const store = new PilotStore();
    store.updateCalendarYield({ autoYieldInMeetings: true, includeTentative: false });
    store.setFixedStatus('Busy', true);

    const engine = new PilotEngine(store, {
      now: () => clock,
      hasPresenceToken: () => true,
      pushPresence: vi.fn(async () => ({ ok: true, httpStatus: 200, error: null })),
      resetPresence: vi.fn(async () => ({ ok: true, httpStatus: 200, error: null })),
    });

    engine.setCalendarEvents([
      {
        id: 'ev-1',
        subject: 'Standup',
        startMs: clock - 60_000,
        endMs: clock + 60_000,
        showAs: 'busy',
        isAllDay: false,
        isCancelled: false,
      },
    ]);
    await engine.tick(true);
    expect(engine.getTelemetry().inCalendarMeeting).toBe(true);

    engine.setCalendarEvents([]);
    await engine.tick(false);
    expect(engine.getTelemetry().inCalendarMeeting).toBe(false);
    expect(engine.getTelemetry().effectiveStatus).toBe('Busy');
  });
});
