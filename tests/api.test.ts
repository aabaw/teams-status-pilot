import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setCapturedAuthForTests } from '../src/api/interceptor';
import { publishPresenceNote, pushForcedAvailability } from '../src/api/presenceClient';
import {
  canAttemptAutoRecovery,
  recordRecoveryAttempt,
  sanitizeHtmlSnapshot,
} from '../src/api/sessionGuard';
import { normalizeTimeString, parseWorkHoursPayload } from '../src/api/workHoursSync';
import { resetMemoryStoreForTests } from '../src/storage/gmBridge';

describe('workHoursSync', () => {
  it('normalizes Graph mailboxSettings workingHours payloads', () => {
    const payload = {
      workingHours: {
        daysOfWeek: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'],
        startTime: '08:30:00.0000000',
        endTime: '17:45:00.0000000',
        timeZone: {
          name: 'W. Europe Standard Time',
        },
      },
    };

    const parsed = parseWorkHoursPayload(
      payload,
      'https://graph.microsoft.com/v1.0/me/mailboxSettings',
      12345,
    );
    expect(parsed).not.toBeNull();
    expect(parsed?.timeZone).toBe('W. Europe Standard Time');
    expect(parsed?.days[0].enabled).toBe(false);
    expect(parsed?.days[1]).toEqual({
      enabled: true,
      startTime: '08:30',
      endTime: '17:45',
    });
    expect(parsed?.days[5].enabled).toBe(true);
    expect(parsed?.days[6].enabled).toBe(false);
  });

  it('parses per-day workHoursAndLocations recurrences', () => {
    const payload = {
      recurrences: [
        { dayOfWeek: 'Monday', startTime: '09:00', endTime: '18:00' },
        { dayOfWeek: 'Friday', startTime: '09:00', endTime: '15:30' },
      ],
    };

    const parsed = parseWorkHoursPayload(payload, 'workHoursAndLocations');
    expect(parsed).not.toBeNull();
    expect(parsed?.days[1]).toEqual({
      enabled: true,
      startTime: '09:00',
      endTime: '18:00',
    });
    expect(parsed?.days[5]).toEqual({
      enabled: true,
      startTime: '09:00',
      endTime: '15:30',
    });
    expect(parsed?.days[2].enabled).toBe(false);
  });

  it('falls back safely on invalid time strings', () => {
    expect(normalizeTimeString('9:05:00', '08:00')).toBe('09:05');
    expect(normalizeTimeString('29:99', '08:00')).toBe('08:00');
    expect(normalizeTimeString(null, '08:00')).toBe('08:00');
  });
});

describe('sessionGuard helpers', () => {
  beforeEach(() => {
    resetMemoryStoreForTests();
  });

  it('redacts emails, JWT tokens, query strings, and input values from diagnostic HTML', () => {
    const fakeJwt = [
      'eyJhbGciOiJIUzI1NiJ9',
      'eyJzdWIiOiIxMjM0NTY3ODkwIn0',
      'dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
    ].join('.');
    const authUrl =
      'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=123&nonce=secret';
    const raw = `
      <div role="dialog" data-user="adrian.user@company.com">
        <a href="${authUrl}">Sign in</a>
        <input type="hidden" value="${fakeJwt}" />
        <span>Token ${fakeJwt}</span>
      </div>
    `;

    const clean = sanitizeHtmlSnapshot(raw);
    expect(clean).not.toContain('adrian.user@company.com');
    expect(clean).not.toContain('nonce=secret');
    expect(clean).not.toContain(fakeJwt);
    expect(clean).toContain('[REDACTED_EMAIL]');
    expect(clean).toContain('[REDACTED_QUERY]');
    expect(clean).toContain('[REDACTED_JWT]');
  });

  it('enforces hourly auto-recovery rate limit to prevent redirect loops', () => {
    const base = 1_750_000_000_000;
    expect(canAttemptAutoRecovery(2, base).allowed).toBe(true);

    recordRecoveryAttempt(base + 1000);
    recordRecoveryAttempt(base + 2000);

    const blocked = canAttemptAutoRecovery(2, base + 3000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.attemptsLastHour).toBe(2);

    // After 1 hour passes, retry budget resets
    const afterHour = canAttemptAutoRecovery(2, base + 3_605_000);
    expect(afterHour.allowed).toBe(true);
  });
});

describe('presenceClient', () => {
  beforeEach(() => {
    setCapturedAuthForTests({
      presence: null,
      graph: null,
      fetchImpl: null,
    });
  });

  it('returns an informative error before a Teams token has been captured', async () => {
    const res = await pushForcedAvailability('Available');
    expect(res.ok).toBe(false);
    expect(res.httpStatus).toBe(0);
  });

  it('sends PUT forceavailability and publishnote requests with captured auth', async () => {
    const mockFetch = vi.fn(
      async () => new Response('{}', { status: 200 }),
    ) as unknown as typeof fetch;
    setCapturedAuthForTests({
      presence: {
        token: 'mock-presence-bearer-token-1234567890',
        baseUrl: 'https://presence.teams.microsoft.com',
        endpointId: 'ep-123',
        capturedAt: 1000,
      },
      fetchImpl: mockFetch,
    });

    const availResult = await pushForcedAvailability('Available');
    expect(availResult.ok).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(2);

    const noteResult = await publishPresenceNote('Focusing', 1_800_000_000_000);
    expect(noteResult.ok).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });
});
