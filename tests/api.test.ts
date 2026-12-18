import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  derivePresenceBaseUrl,
  extractTokenFromStorageValue,
  scanStorageForPresenceToken,
  scorePresenceJwt,
  setCapturedAuthForTests,
  tryCaptureTokenFromBrowserStorage,
} from '../src/api/interceptor';
import {
  buildAvailabilityPayload,
  formatNoteMessage,
  publishPresenceNote,
  pushForcedAvailability,
  resetForcedAvailability,
} from '../src/api/presenceClient';
import {
  canAttemptAutoRecovery,
  recordRecoveryAttempt,
  sanitizeHtmlSnapshot,
} from '../src/api/sessionGuard';
import { normalizeTimeString, parseWorkHoursPayload } from '../src/api/workHoursSync';
import { resetMemoryStoreForTests } from '../src/storage/gmBridge';

function toBase64Url(text: string): string {
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function makeTestJwt(payload: Record<string, unknown>): string {
  const header = toBase64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = toBase64Url(JSON.stringify(payload));
  return `${header}.${body}.signature-placeholder-123456`;
}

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

    const afterHour = canAttemptAutoRecovery(2, base + 3_605_000);
    expect(afterHour.allowed).toBe(true);
  });
});

describe('presenceClient and multi-source token discovery', () => {
  beforeEach(() => {
    setCapturedAuthForTests({
      presence: null,
      graph: null,
      fetchImpl: null,
    });
  });

  it('extracts regional /ups/<region> base URLs from Teams v2 requests', () => {
    expect(
      derivePresenceBaseUrl('https://teams.cloud.microsoft/ups/emea/v1/me/forceavailability/'),
    ).toBe('https://teams.cloud.microsoft/ups/emea');
    expect(
      derivePresenceBaseUrl('https://teams.cloud.microsoft/ups/amer/v1/me/reportmyactivity/'),
    ).toBe('https://teams.cloud.microsoft/ups/amer');
  });

  it('returns an informative error before a Teams token has been captured', async () => {
    expect(tryCaptureTokenFromBrowserStorage()).toBeNull();
    const res = await pushForcedAvailability('Available');
    expect(res.ok).toBe(false);
    expect(res.httpStatus).toBe(0);
  });

  it('sends PUT forceavailability matching Teams v2 payload and publishnote requests', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;

    setCapturedAuthForTests({
      presence: {
        token: 'mock-presence-bearer-token-1234567890',
        baseUrl: 'https://teams.cloud.microsoft/ups/emea',
        endpointId: 'ep-123',
        sessionId: 'sess-456',
        clientVersion: '1415/26113008715',
        source: 'fetch',
        capturedAt: 1000,
      },
      fetchImpl: mockFetch,
    });

    const availResult = await pushForcedAvailability('Busy');
    expect(availResult.ok).toBe(true);
    expect(calls[0]?.url).toBe('https://teams.cloud.microsoft/ups/emea/v1/me/forceavailability/');
    expect(calls[0]?.init?.body).toBe(JSON.stringify({ availability: 'Busy' }));

    const noteResult = await publishPresenceNote('Focusing', 1_800_000_000_000);
    expect(noteResult.ok).toBe(true);
    expect(calls[1]?.url).toBe('https://teams.cloud.microsoft/ups/emea/v1/me/publishnote');
  });

  it('prioritizes valid presence-audience JWTs over Delve/Loki or expired tokens', () => {
    const futureExp = Math.floor(Date.now() / 1000) + 3600;
    const pastExp = Math.floor(Date.now() / 1000) - 120;

    const delveJwt = makeTestJwt({ aud: 'https://loki.delve.office.com/', exp: futureExp });
    const expiredPresenceJwt = makeTestJwt({
      aud: 'https://presence.teams.microsoft.com',
      exp: pastExp,
    });
    const validPresenceJwt = makeTestJwt({
      aud: 'https://presence.teams.microsoft.com',
      exp: futureExp,
    });

    expect(scorePresenceJwt(delveJwt)).toBe(-1);
    expect(scorePresenceJwt(expiredPresenceJwt)).toBe(-1);
    expect(scorePresenceJwt(validPresenceJwt)).toBe(100);

    expect(
      extractTokenFromStorageValue(
        'msal-bundle',
        JSON.stringify({ loki: delveJwt, presence: validPresenceJwt }),
      ),
    ).toBe(validPresenceJwt);

    const entries: Array<[string, string]> = [
      ['LokiAuthToken', JSON.stringify({ token: delveJwt })],
      [
        'msal.accesstoken.presence',
        JSON.stringify({
          secret: validPresenceJwt,
          regionUrl: 'https://teams.cloud.microsoft/ups/emea',
        }),
      ],
    ];

    const mockStorage: Storage = {
      length: entries.length,
      clear: () => {},
      getItem: (k: string) => entries.find(([key]) => key === k)?.[1] ?? null,
      key: (idx: number) => entries[idx]?.[0] ?? null,
      removeItem: () => {},
      setItem: () => {},
    };

    const captured = scanStorageForPresenceToken([mockStorage]);
    expect(captured?.token).toBe(validPresenceJwt);
    expect(captured?.source).toBe('storage');
    expect(captured?.baseUrl).toBe('https://teams.cloud.microsoft/ups/emea');
  });
  it('sends OffWork activity for Offline status and resets presence with empty body', async () => {
    expect(buildAvailabilityPayload('Busy')).toEqual({ availability: 'Busy' });
    expect(buildAvailabilityPayload('Offline')).toEqual({
      availability: 'Offline',
      activity: 'OffWork',
    });
    expect(formatNoteMessage('Out for lunch', true)).toBe('Out for lunch<pinnednote></pinnednote>');
    expect(formatNoteMessage('Out for lunch', false)).toBe('Out for lunch');

    const calls: Array<{ url: string; body: string }> = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), body: String(init?.body ?? '') });
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;

    setCapturedAuthForTests({
      presence: {
        token: 'mock-presence-bearer-token-1234567890',
        baseUrl: 'https://teams.cloud.microsoft/ups/emea',
        endpointId: null,
        sessionId: null,
        clientVersion: null,
        source: 'storage',
        capturedAt: 1000,
      },
      fetchImpl: mockFetch,
    });

    const offlineRes = await pushForcedAvailability('Offline');
    expect(offlineRes.ok).toBe(true);
    expect(calls[0]?.body).toBe(JSON.stringify({ availability: 'Offline', activity: 'OffWork' }));

    const resetRes = await resetForcedAvailability();
    expect(resetRes.ok).toBe(true);
    expect(calls[1]?.body).toBe('');
  });

  it('probes /ups/amer fallback if unconfirmed /ups/emea returns 404', async () => {
    const attemptedUrls: string[] = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      attemptedUrls.push(url);
      if (url.includes('/ups/emea/')) {
        return new Response('Not Found', { status: 404 });
      }
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;

    setCapturedAuthForTests({
      presence: {
        token: 'mock-presence-bearer-token-1234567890',
        baseUrl: 'https://teams.cloud.microsoft/ups/emea',
        endpointId: null,
        sessionId: null,
        clientVersion: null,
        source: 'storage',
        capturedAt: 1000,
      },
      fetchImpl: mockFetch,
    });

    const res = await pushForcedAvailability('Busy');
    expect(res.ok).toBe(true);
    expect(attemptedUrls).toEqual([
      'https://teams.cloud.microsoft/ups/emea/v1/me/forceavailability/',
      'https://teams.cloud.microsoft/ups/amer/v1/me/forceavailability/',
    ]);
  });

  it('parses calendarView events and detects active blocking meetings', async () => {
    const { fetchCalendarViewFromGraph, findActiveBlockingMeeting, parseCalendarEventsPayload } =
      await import('../src/api/calendarSync');
    const now = new Date('2026-12-18T10:30:00.000Z').getTime();

    const events = parseCalendarEventsPayload({
      value: [
        {
          id: 'ev-1',
          subject: 'Sprint Sync',
          start: { dateTime: '2026-12-18T10:00:00.000Z', timeZone: 'UTC' },
          end: { dateTime: '2026-12-18T11:00:00.000Z', timeZone: 'UTC' },
          showAs: 'busy',
        },
        {
          id: 'ev-2',
          subject: 'Optional Review',
          start: { dateTime: '2026-12-18T10:00:00.000Z', timeZone: 'UTC' },
          end: { dateTime: '2026-12-18T11:00:00.000Z', timeZone: 'UTC' },
          showAs: 'tentative',
        },
      ],
    });

    expect(events.length).toBe(2);
    expect(
      findActiveBlockingMeeting(
        events,
        {
          autoYieldInMeetings: true,
          includeTentative: false,
          includeAllDayBusy: false,
          pollMinutes: 10,
        },
        now,
      )?.subject,
    ).toBe('Sprint Sync');

    const missingToken = await fetchCalendarViewFromGraph(now);
    expect(missingToken.events).toEqual([]);
    expect(missingToken.error).toContain('No Graph token');
  });

  it('uses updated baseUrl when resetForcedAvailability retries with empty JSON body', async () => {
    const calls: Array<{ url: string; body: string }> = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = String(init?.body ?? '');
      calls.push({ url, body });
      if (url.includes('/ups/emea/')) {
        return new Response('Not Found', { status: 404 });
      }
      if (url.includes('/ups/amer/') && body === '') {
        return new Response('Length Required', { status: 411 });
      }
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;

    setCapturedAuthForTests({
      presence: {
        token: 'mock-presence-bearer-token-1234567890',
        baseUrl: 'https://teams.cloud.microsoft/ups/emea',
        endpointId: null,
        sessionId: null,
        clientVersion: null,
        source: 'storage',
        capturedAt: Date.now(),
      },
      fetchImpl: mockFetch,
    });

    const res = await resetForcedAvailability();
    expect(res.ok).toBe(true);
    expect(calls[calls.length - 1]).toEqual({
      url: 'https://teams.cloud.microsoft/ups/amer/v1/me/forceavailability/',
      body: '{}',
    });
  });

  it('rejects empty workingHours.daysOfWeek payloads instead of disabling every day', () => {
    expect(
      parseWorkHoursPayload({
        workingHours: {
          daysOfWeek: [],
          startTime: '09:00:00',
          endTime: '18:00:00',
        },
      }),
    ).toBeNull();
  });
});
