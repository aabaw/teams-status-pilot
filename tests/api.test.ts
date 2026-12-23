import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  derivePresenceBaseUrl,
  discoverRegionFromPerformanceEntries,
  extractRegionHintFromUrl,
  extractTokenFromStorageValue,
  getRegionalUpsProbeOrder,
  isGraphUrl,
  isTeamsUrl,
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
  classifyAuthEndpoint,
  findTeamsTimeoutAction,
  hasActiveCallDomControls,
  isInRealConnectedCall,
  isTeamsAuthRedirectUrl,
  notifyHttpAuthFailure,
  notifyHttpAuthSuccess,
  notifyRealCallStateChange,
  recordRecoveryAttempt,
  redactDiagnosticUrl,
  sanitizeHtmlSnapshot,
  startSessionGuard,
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
          name: 'Pacific Standard Time',
        },
      },
    };

    const parsed = parseWorkHoursPayload(
      payload,
      'https://graph.microsoft.com/v1.0/me/mailboxSettings',
      12345,
    );
    expect(parsed).not.toBeNull();
    expect(parsed?.timeZone).toBe('Pacific Standard Time');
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

  it('redacts emails, UUIDs, MRIs, JWTs, query strings, and values from diagnostic HTML', () => {
    const fakeJwt = [
      'eyJhbGciOiJIUzI1NiJ9',
      'eyJzdWIiOiIxMjM0NTY3ODkwIn0',
      'dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
    ].join('.');
    const sampleOid = '11111111-2222-4333-8444-555555555555';
    const authUrl =
      'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=123&nonce=secret';
    const raw = `
      <div role="dialog" data-user="pilot.user@example.com" data-oid="${sampleOid}">
        <span data-mri="8:orgid:${sampleOid}">/api/mt/part/region-01/beta</span>
        <a href="${authUrl}">Sign in</a>
        <input type="hidden" value="${fakeJwt}" />
        <span>Token ${fakeJwt}</span>
      </div>
    `;

    const clean = sanitizeHtmlSnapshot(raw);
    expect(clean).not.toContain('pilot.user@example.com');
    expect(clean).not.toContain(sampleOid);
    expect(clean).not.toContain('region-01');
    expect(clean).not.toContain('nonce=secret');
    expect(clean).not.toContain(fakeJwt);
    expect(clean).toContain('[REDACTED_EMAIL]');
    expect(clean).toContain('[REDACTED_ID]');
    expect(clean).toContain('[REDACTED_MRI]');
    expect(clean).toContain('[REDACTED_REGION]');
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

  it('classifies auth endpoints, redacts IDs/regions, and checks Entra redirects', () => {
    const sampleUserId = '00000000-0000-4000-8000-000000000001';
    const authzUrl = 'https://teams.microsoft.com/api/authsvc/v1.0/authz';
    const cookieUrl = `https://teams.cloud.microsoft/api/mt/part/region-01/beta/users/${sampleUserId}/cookiev2`;
    const regUrl = 'https://teams.cloud.microsoft/registrar/prod/V2/registrations';
    const fpUrl = 'https://api.flightproxy.teams.microsoft.com/api/v2/ep/node-01/conv/sample-id';
    const graphUrl = 'https://graph.microsoft.com/v1.0/me/calendarView';

    expect(classifyAuthEndpoint(authzUrl)).toEqual({ category: 'authz', isCore: true });
    expect(classifyAuthEndpoint(cookieUrl)).toEqual({ category: 'cookie', isCore: true });
    expect(classifyAuthEndpoint(regUrl)).toEqual({ category: 'registrar', isCore: true });
    expect(classifyAuthEndpoint(fpUrl)).toEqual({ category: 'flightproxy', isCore: false });
    expect(classifyAuthEndpoint(graphUrl)).toEqual({ category: 'graph', isCore: false });

    expect(redactDiagnosticUrl(`${cookieUrl}?x=1`)).toBe(
      'https://teams.cloud.microsoft/api/mt/part/[REDACTED_REGION]' +
        '/beta/users/[REDACTED_ID]/cookiev2',
    );
    expect(redactDiagnosticUrl(fpUrl)).toBe(
      'https://api.flightproxy.teams.microsoft.com/api/v2/ep/[REDACTED_EP]/conv/[REDACTED_CONV]',
    );

    const goodRedirect =
      'https://login.microsoftonline.com/common/oauth2/v2.0/authorize' +
      '?redirect_uri=https%3A%2F%2Fteams.cloud.microsoft%2Fv2%2F';
    const badRedirect =
      'https://login.microsoftonline.com/common/oauth2/v2.0/authorize' +
      '?redirect_uri=https%3A%2F%2Fevil.example%2Fteams.cloud.microsoft';
    expect(isTeamsAuthRedirectUrl(goodRedirect)).toBe(true);
    expect(isTeamsAuthRedirectUrl(badRedirect)).toBe(false);
  });

  it('matches localized M365 timeout dialogs and detects live call DOM controls', () => {
    const makeEl = (opts: {
      tagName?: string;
      text?: string;
      attrs?: Record<string, string>;
      hidden?: boolean;
      disabled?: boolean;
      children?: Record<string, HTMLElement[]>;
    }) => {
      const attrs = opts.attrs ?? {};
      const el = {
        tagName: opts.tagName ?? 'DIV',
        textContent: opts.text ?? '',
        hidden: opts.hidden ?? false,
        disabled: opts.disabled ?? false,
        isConnected: true,
        outerHTML: `<div role="dialog">${opts.text ?? ''}</div>`,
        getAttribute: (k: string) => attrs[k] ?? null,
        getClientRects: () => [{ width: 100, height: 32 }],
        click: vi.fn(),
        querySelectorAll: (selector: string) => opts.children?.[selector] ?? [],
      };
      return el as unknown as HTMLElement;
    };

    const localizedPrompts = [
      { body: 'Ihre Sitzung ist abgelaufen. Bitte erneut anmelden.', cta: 'Erneut anmelden' },
      { body: 'Tu sesión ha expirado. Vuelva a iniciar sesión.', cta: 'Iniciar sesión' },
      { body: 'Votre session a expiré. Veuillez vous reconnecter.', cta: 'Se reconnecter' },
    ];
    for (const sample of localizedPrompts) {
      const btn = makeEl({ tagName: 'BUTTON', text: sample.cta });
      const dialog = makeEl({
        text: sample.body,
        children: {
          'button, a[role="button"], [role="button"]': [btn],
        },
      });
      const fakeDocWithModal = {
        querySelectorAll: (sel: string) => (sel.includes('[role="dialog"]') ? [dialog] : []),
      } as unknown as ParentNode;
      expect(findTeamsTimeoutAction(fakeDocWithModal)?.matchedText).toBe(sample.cta);
    }

    const idleDoc = {
      querySelectorAll: () => [],
    } as unknown as ParentNode;
    expect(hasActiveCallDomControls(idleDoc)).toBe(false);
    expect(isInRealConnectedCall(idleDoc)).toBe(false);

    const hangupBtn = makeEl({ tagName: 'BUTTON', attrs: { 'data-tid': 'hangup-main-btn' } });
    const inCallDoc = {
      querySelectorAll: (sel: string) => (sel.includes('hangup-main-btn') ? [hangupBtn] : []),
    } as unknown as ParentNode;
    expect(hasActiveCallDomControls(inCallDoc)).toBe(true);
    expect(isInRealConnectedCall(inCallDoc)).toBe(true);
  });

  it('defers auth-storm reload during a real call and resumes when the call ends', () => {
    vi.useFakeTimers();
    const globalObj = globalThis as Record<string, unknown>;
    const origWin = globalObj.window;
    const origDoc = globalObj.document;
    const origMo = globalObj.MutationObserver;

    try {
      let inCall = true;
      let reloads = 0;
      const now = 1_798_014_065_000;

      const fakeWin = {
        location: { hostname: 'teams.cloud.microsoft', href: 'https://teams.cloud.microsoft/' },
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis),
        setInterval: globalThis.setInterval.bind(globalThis),
        clearInterval: globalThis.clearInterval.bind(globalThis),
      };
      const fakeDoc = {
        readyState: 'complete',
        documentElement: null,
        querySelectorAll: () => [],
        addEventListener: () => {},
        removeEventListener: () => {},
      };
      class FakeMo {
        observe(): void {}
        disconnect(): void {}
      }

      globalObj.window = fakeWin;
      globalObj.document = fakeDoc;
      globalObj.MutationObserver = FakeMo;

      const stop = startSessionGuard({
        isInRealCall: () => inCall,
        reloadPage: () => {
          reloads += 1;
        },
        stormGraceMs: 5_000,
        callEndSettleMs: 1_000,
        now: () => now,
      });

      const sampleUserId = '00000000-0000-4000-8000-000000000001';
      const settingsUrl =
        'https://teams.cloud.microsoft/api/mt/part/region-01/beta/me/settings/meetingConfiguration';
      const cookieUrl = `https://teams.cloud.microsoft/api/mt/part/region-01/beta/users/${sampleUserId}/cookiev2`;
      const authzUrl = 'https://teams.microsoft.com/api/authsvc/v1.0/authz';

      notifyHttpAuthFailure(settingsUrl, 401);
      notifyHttpAuthFailure(cookieUrl, 401);
      notifyHttpAuthFailure(authzUrl, 401);

      vi.advanceTimersByTime(20_000);
      expect(reloads).toBe(0);

      // Unrelated settings recovery must NOT cancel failing cookie/authz storm
      notifyHttpAuthSuccess(settingsUrl);

      // Call finishes -> recovery triggers right after settle window
      inCall = false;
      notifyRealCallStateChange(false);
      vi.advanceTimersByTime(1_500);
      expect(reloads).toBe(1);

      stop();
    } finally {
      globalObj.window = origWin;
      globalObj.document = origDoc;
      globalObj.MutationObserver = origMo;
      vi.useRealTimers();
    }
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

  it('derives /ups/<region> base URLs and discovers regions from runtime URLs', () => {
    expect(
      derivePresenceBaseUrl('https://teams.cloud.microsoft/ups/emea/v1/me/forceavailability/'),
    ).toBe('https://teams.cloud.microsoft/ups/emea');
    expect(
      derivePresenceBaseUrl('https://teams.cloud.microsoft/ups/amer/v1/me/reportmyactivity/'),
    ).toBe('https://teams.cloud.microsoft/ups/amer');
    expect(
      derivePresenceBaseUrl('https://gov.teams.microsoft.us/ups/gcc/v1/me/forceavailability/'),
    ).toBe('https://gov.teams.microsoft.us/ups/gcc');

    expect(
      extractRegionHintFromUrl(
        'https://teams.cloud.microsoft/api/mt/part/apac-01/beta/me/settings/meetingConfiguration',
      ),
    ).toBe('apac');
    expect(
      extractRegionHintFromUrl('https://teams.cloud.microsoft/ups/amer/v1/me/forceavailability/'),
    ).toBe('amer');

    expect(
      discoverRegionFromPerformanceEntries([
        { name: 'https://evil.example/ups/fake/v1/me/forceavailability/' },
        {
          name: 'https://teams.cloud.microsoft/api/mt/part/apac-01/beta/me/settings/general',
        },
      ]),
    ).toBe('apac');
    expect(
      discoverRegionFromPerformanceEntries([
        { name: 'https://teams.cloud.microsoft/ups/amer/v1/me/presence' },
      ]),
    ).toBe('amer');
  });

  it('rejects spoofed URLs containing Microsoft domains in path, query, or userinfo', () => {
    const spoofGraph = 'https://evil.example/?next=https://graph.microsoft.com/v1.0/me';
    const spoofGraphSub = 'https://graph.microsoft.com.evil.example/v1.0/me';
    const spoofTeams = 'https://teams.cloud.microsoft@evil.example/api/authsvc/v1.0/authz';
    const spoofTeamsPath = 'https://evil.example/teams.cloud.microsoft/ups/amer/v1/me/presence';

    expect(isGraphUrl(spoofGraph)).toBe(false);
    expect(isGraphUrl(spoofGraphSub)).toBe(false);
    expect(isGraphUrl('https://graph.microsoft.com/v1.0/me')).toBe(true);
    expect(isGraphUrl('https://graph.microsoft.us/v1.0/me')).toBe(true);

    expect(isTeamsUrl(spoofTeams)).toBe(false);
    expect(isTeamsUrl(spoofTeamsPath)).toBe(false);
    expect(isTeamsUrl('https://teams.cloud.microsoft/api/authsvc/v1.0/authz')).toBe(true);

    expect(classifyAuthEndpoint(spoofGraph)).toBeNull();
    expect(classifyAuthEndpoint(spoofGraphSub)).toBeNull();
    expect(classifyAuthEndpoint(spoofTeams)).toBeNull();
    expect(classifyAuthEndpoint(spoofTeamsPath)).toBeNull();
    expect(extractRegionHintFromUrl(spoofTeamsPath)).toBeNull();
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
        baseUrl: 'https://teams.cloud.microsoft/ups/amer',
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
    expect(calls[0]?.url).toBe('https://teams.cloud.microsoft/ups/amer/v1/me/forceavailability/');
    expect(calls[0]?.init?.body).toBe(JSON.stringify({ availability: 'Busy' }));

    const noteResult = await publishPresenceNote('Focusing', 1_800_000_000_000);
    expect(noteResult.ok).toBe(true);
    expect(calls[1]?.url).toBe('https://teams.cloud.microsoft/ups/amer/v1/me/publishnote');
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
        }),
      ],
      [
        'tmp.auth.v1.Discover.DISCOVER-REGION-GTM',
        JSON.stringify({
          middleTier: 'https://teams.cloud.microsoft/api/mt/part/apac-01',
          unifiedPresence: 'https://teams.cloud.microsoft/ups/apac',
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
    expect(captured?.baseUrl).toBe('https://teams.cloud.microsoft/ups/apac');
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
        baseUrl: 'https://teams.cloud.microsoft/ups/amer',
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

  it('probes alternate regional UPS endpoints if unconfirmed region returns 404', async () => {
    const attemptedUrls: string[] = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      attemptedUrls.push(url);
      if (url.includes('/ups/region-a/')) {
        return new Response('Not Found', { status: 404 });
      }
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;

    setCapturedAuthForTests({
      presence: {
        token: 'mock-presence-bearer-token-1234567890',
        baseUrl: 'https://teams.cloud.microsoft/ups/region-a',
        endpointId: null,
        sessionId: null,
        clientVersion: null,
        source: 'storage',
        capturedAt: 1000,
      },
      fetchImpl: mockFetch,
    });

    const expectedFallback = getRegionalUpsProbeOrder()[0];
    const res = await pushForcedAvailability('Busy');
    expect(res.ok).toBe(true);
    expect(attemptedUrls).toEqual([
      'https://teams.cloud.microsoft/ups/region-a/v1/me/forceavailability/',
      `https://teams.cloud.microsoft/ups/${expectedFallback}/v1/me/forceavailability/`,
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
    const targetRegion = getRegionalUpsProbeOrder()[0];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = String(init?.body ?? '');
      calls.push({ url, body });
      if (url.includes('/ups/region-a/')) {
        return new Response('Not Found', { status: 404 });
      }
      if (url.includes(`/ups/${targetRegion}/`) && body === '') {
        return new Response('Length Required', { status: 411 });
      }
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;

    setCapturedAuthForTests({
      presence: {
        token: 'mock-presence-bearer-token-1234567890',
        baseUrl: 'https://teams.cloud.microsoft/ups/region-a',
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
      url: `https://teams.cloud.microsoft/ups/${targetRegion}/v1/me/forceavailability/`,
      body: '{}',
    });
  });

  it('upgrades an already-captured storage token baseUrl when region hints arrive later', () => {
    const futureExp = Math.floor(Date.now() / 1000) + 3600;
    const skypeJwt = makeTestJwt({ aud: 'https://api.spaces.skype.com', exp: futureExp });

    setCapturedAuthForTests({
      presence: {
        token: skypeJwt,
        baseUrl: 'https://teams.cloud.microsoft/ups/amer',
        endpointId: null,
        sessionId: null,
        clientVersion: null,
        source: 'storage',
        capturedAt: Date.now(),
      },
    });

    // JSON middle-tier hint upgrades unconfirmed storage baseUrl
    extractTokenFromStorageValue(
      'tmp.auth.v1.Discover.MT-ONLY',
      JSON.stringify({ middleTier: 'https://teams.cloud.microsoft/api/mt/part/apac-02' }),
    );
    expect(tryCaptureTokenFromBrowserStorage()?.baseUrl).toBe(
      'https://teams.cloud.microsoft/ups/apac',
    );

    // Explicit DISCOVER-REGION-GTM /ups/<region> URL overrides middle-tier hint
    extractTokenFromStorageValue(
      'tmp.auth.v1.Discover.DISCOVER-REGION-GTM',
      JSON.stringify({ unifiedPresenceService: 'https://teams.cloud.microsoft/ups/emea' }),
    );
    expect(tryCaptureTokenFromBrowserStorage()?.baseUrl).toBe(
      'https://teams.cloud.microsoft/ups/emea',
    );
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
