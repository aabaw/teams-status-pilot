import { describe, expect, it } from 'vitest';
import { createDefaultState } from '../src/storage/defaults';
import type { RuntimeTelemetry } from '../src/types';
import {
  buildPillSummary,
  computeSnappedPillPosition,
  formatCountdown,
  matchesShortcut,
  normalizeShortcutString,
  shouldMinimizeOnOutsidePointerDown,
} from '../src/ui/formatters';
import { inferFluentThemeKind, parseRgbLuminance } from '../src/ui/themeObserver';

function createBaseTelemetry(overrides: Partial<RuntimeTelemetry> = {}): RuntimeTelemetry {
  return {
    tokenCaptured: true,
    inActiveCall: false,
    inCalendarMeeting: false,
    calendarMeetingSubject: null,
    screenSharing: false,
    scheduleDormant: false,
    inLunchWindow: false,
    effectiveStatus: 'Available',
    nextTransitionAt: null,
    lastPushAt: null,
    lastError: null,
    ...overrides,
  };
}

describe('UI formatters and pill summary', () => {
  it('formats mm:ss and h:mm:ss countdown timers cleanly', () => {
    expect(formatCountdown(45_000)).toBe('00:45');
    expect(formatCountdown(15 * 60_000)).toBe('15:00');
    expect(formatCountdown(3_665_000)).toBe('1:01:05');
  });

  it('summarizes off, fixed, simulation, timed, and dormant states for the mini pill', () => {
    const state = createDefaultState();
    const telemetry = createBaseTelemetry();

    expect(buildPillSummary(state, telemetry)).toEqual({
      primary: 'Native',
      secondary: 'Teams',
      badgeStatus: null,
    });

    state.schedule.source = 'manual';
    expect(buildPillSummary(state, telemetry)).toEqual({
      primary: 'Native',
      secondary: 'Scheduled',
      badgeStatus: null,
    });
    state.schedule.source = 'disabled';

    state.pilotEnabled = false;
    expect(buildPillSummary(state, telemetry)).toEqual({
      primary: 'Pilot Off',
      secondary: 'Native',
      badgeStatus: null,
    });
    state.pilotEnabled = true;

    state.mode = 'fixed';
    state.fixedStatus = 'DoNotDisturb';
    expect(buildPillSummary(state, telemetry)).toEqual({
      primary: 'DND',
      secondary: 'Fixed',
      badgeStatus: 'DoNotDisturb',
    });

    state.mode = 'simulation';
    state.simulation.availablePercent = 75;
    expect(buildPillSummary(state, createBaseTelemetry({ effectiveStatus: 'Away' }))).toEqual({
      primary: 'Away',
      secondary: 'Sim 75%',
      badgeStatus: 'Away',
    });

    expect(
      buildPillSummary(
        state,
        createBaseTelemetry({ scheduleDormant: true, effectiveStatus: null }),
      ),
    ).toEqual({
      primary: 'Dormant',
      secondary: 'Off-hours',
      badgeStatus: null,
    });

    expect(
      buildPillSummary(
        state,
        createBaseTelemetry({ scheduleDormant: true, effectiveStatus: 'Offline' }),
      ),
    ).toEqual({
      primary: 'Offline',
      secondary: 'Off-hours',
      badgeStatus: 'Offline',
    });

    state.mode = 'timed';
    state.timedOverride = {
      active: true,
      status: 'Busy',
      startedAt: 1_000,
      expiresAt: 61_000,
      returnMode: 'simulation',
      macroId: null,
      note: '',
    };
    expect(buildPillSummary(state, telemetry, 1_000)).toEqual({
      primary: 'Busy',
      secondary: '01:00',
      badgeStatus: 'Busy',
    });
  });

  it('normalizes and matches keyboard cloak shortcuts accurately', () => {
    expect(normalizeShortcutString('alt + shift + p')).toBe('Alt+Shift+P');
    expect(normalizeShortcutString('x')).toBe('Alt+Shift+X');

    expect(
      matchesShortcut(
        { altKey: true, shiftKey: true, ctrlKey: false, metaKey: false, key: 'p' },
        'Alt+Shift+P',
      ),
    ).toBe(true);

    expect(
      matchesShortcut(
        { altKey: false, shiftKey: true, ctrlKey: false, metaKey: false, key: 'P' },
        'Alt+Shift+P',
      ),
    ).toBe(false);

    // Shifted numeric shortcuts fall back to KeyboardEvent.code (e.g. Alt+Shift+1 -> '!' / Digit1)
    expect(
      matchesShortcut(
        {
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          key: '!',
          code: 'Digit1',
        },
        'Alt+Shift+1',
      ),
    ).toBe(true);
  });

  it('snaps dragged pill coordinates to the nearest viewport corner with clamped offsets', () => {
    const snapped = computeSnappedPillPosition({
      rectLeft: 30,
      rectTop: 40,
      rectWidth: 140,
      rectHeight: 34,
      viewportWidth: 1280,
      viewportHeight: 800,
    });
    expect(snapped).toEqual({
      corner: 'top-left',
      offsetX: 30,
      offsetY: 40,
    });

    const bottomRight = computeSnappedPillPosition({
      rectLeft: 1120,
      rectTop: 750,
      rectWidth: 140,
      rectHeight: 34,
      viewportWidth: 1280,
      viewportHeight: 800,
    });
    expect(bottomRight).toEqual({
      corner: 'bottom-right',
      offsetX: 20,
      offsetY: 16,
    });
  });

  it('minimizes open panel on outside pointerdown and ignores inside or synthetic events', () => {
    const hostEl = { id: 'tsp-shadow-host' };
    const panelBtn = { id: 'inner-btn' };
    const teamsChatEl = { id: 'teams-chat-pane' };

    expect(
      shouldMinimizeOnOutsidePointerDown({
        event: {
          isTrusted: true,
          target: teamsChatEl,
          composedPath: () => [teamsChatEl],
        },
        hostElement: hostEl,
        minimized: false,
        hidden: false,
      }),
    ).toBe(true);

    // Clicks inside the shadow tree include hostEl in composedPath -> keep open
    expect(
      shouldMinimizeOnOutsidePointerDown({
        event: {
          isTrusted: true,
          target: hostEl,
          composedPath: () => [panelBtn, hostEl],
        },
        hostElement: hostEl,
        minimized: false,
        hidden: false,
      }),
    ).toBe(false);

    // Untrusted synthetic events or already-minimized panels are ignored
    expect(
      shouldMinimizeOnOutsidePointerDown({
        event: {
          isTrusted: false,
          target: teamsChatEl,
          composedPath: () => [teamsChatEl],
        },
        hostElement: hostEl,
        minimized: false,
        hidden: false,
      }),
    ).toBe(false);

    expect(
      shouldMinimizeOnOutsidePointerDown({
        event: {
          isTrusted: true,
          target: teamsChatEl,
        },
        hostElement: hostEl,
        minimized: true,
        hidden: false,
      }),
    ).toBe(false);
  });
});

describe('Fluent theme observer helpers', () => {
  it('computes luminance from RGB and hex colors and infers dark, light, and high-contrast', () => {
    expect(parseRgbLuminance('#ffffff')).toBeCloseTo(1, 2);
    expect(parseRgbLuminance('rgb(31, 31, 31)')).toBeLessThan(0.2);
    expect(parseRgbLuminance('rgba(0, 0, 0, 0)')).toBeNull();

    expect(
      inferFluentThemeKind({
        classNames: 'fui-FluentProvider teams-dark-theme',
        backgroundSample: 'rgb(41, 41, 41)',
        prefersDark: false,
        forcedColors: false,
      }),
    ).toBe('dark');

    expect(
      inferFluentThemeKind({
        classNames: 'fui-FluentProvider',
        backgroundSample: '#ffffff',
        prefersDark: true,
        forcedColors: false,
      }),
    ).toBe('light');

    expect(
      inferFluentThemeKind({
        classNames: 'fui-FluentProvider',
        backgroundSample: '#000000',
        prefersDark: true,
        forcedColors: true,
      }),
    ).toBe('high-contrast');
  });
});
