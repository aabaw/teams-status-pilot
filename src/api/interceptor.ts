export interface CapturedPresenceAuth {
  token: string;
  baseUrl: string;
  endpointId: string | null;
  sessionId: string | null;
  clientVersion: string | null;
  capturedAt: number;
}

export interface CapturedGraphAuth {
  token: string;
  capturedAt: number;
}

export interface InterceptorCallbacks {
  shouldForceActiveReport?: () => boolean;
  onPresenceToken?: (auth: CapturedPresenceAuth) => void;
  onGraphToken?: (auth: CapturedGraphAuth) => void;
  onWorkHoursPayload?: (url: string, payload: unknown) => void;
  onCallActivityChange?: (inCall: boolean) => void;
  onScreenShareChange?: (sharing: boolean) => void;
  onAuthFailure?: (url: string, status: number) => void;
}

const DEFAULT_PRESENCE_BASE_URL = 'https://teams.cloud.microsoft/ups/emea';
const CALL_ACTIVITIES = new Set([
  'InACall',
  'InAConferenceCall',
  'InAMeeting',
  'Presenting',
  'UrgentInterruptionsOnly',
]);

let installed = false;
let nativeFetchRef: typeof fetch | null = null;
let latestPresenceAuth: CapturedPresenceAuth | null = null;
let latestGraphAuth: CapturedGraphAuth | null = null;
let activeShareStreams = 0;
let currentCallbacks: InterceptorCallbacks = {};

function getTargetWindow(): Window & typeof globalThis {
  if (typeof unsafeWindow !== 'undefined') {
    return unsafeWindow;
  }
  return window;
}

function extractRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  return input.url;
}

function readHeaderCaseInsensitive(headers: HeadersInit | undefined, name: string): string | null {
  if (!headers) {
    return null;
  }
  const lowerTarget = name.toLowerCase();
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    return headers.get(name) ?? headers.get(lowerTarget);
  }
  if (Array.isArray(headers)) {
    const match = headers.find(([key]) => key.toLowerCase() === lowerTarget);
    return match ? match[1] : null;
  }
  const record = headers as Record<string, string>;
  for (const [key, val] of Object.entries(record)) {
    if (key.toLowerCase() === lowerTarget) {
      return val;
    }
  }
  return null;
}

function extractHeaderValue(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  name: string,
): string | null {
  const fromInit = readHeaderCaseInsensitive(init?.headers, name);
  if (fromInit) {
    return fromInit;
  }
  if (typeof Request !== 'undefined' && input instanceof Request) {
    return readHeaderCaseInsensitive(input.headers, name);
  }
  return null;
}

function extractBearerToken(input: RequestInfo | URL, init?: RequestInit): string | null {
  const raw = extractHeaderValue(input, init, 'authorization');
  if (!raw || !raw.startsWith('Bearer ')) {
    return null;
  }
  const token = raw.slice('Bearer '.length).trim();
  return token.length > 20 ? token : null;
}

function isPresenceUrl(url: string): boolean {
  return (
    url.includes('/ups/') ||
    url.includes('presence.teams.microsoft.com') ||
    url.includes('presence.teams.cloud.microsoft') ||
    url.includes('/v1/me/forceavailability') ||
    url.includes('/v1/me/reportmyactivity') ||
    url.includes('/v1/me/publishnote') ||
    url.includes('/v1/me/endpoints')
  );
}

function isWorkHoursUrl(url: string): boolean {
  const lower = url.toLowerCase();
  return (
    lower.includes('/mailboxsettings') ||
    lower.includes('/workhoursandlocations') ||
    lower.includes('workinghours')
  );
}

export function derivePresenceBaseUrl(url: string, fallbackBase?: string | null): string {
  try {
    const parsed = new URL(url, 'https://teams.cloud.microsoft');
    const upsMatch = /^(https?:\/\/[^/]+\/ups\/[^/]+)/.exec(parsed.toString());
    if (upsMatch?.[1]) {
      return upsMatch[1];
    }
    if (parsed.hostname.includes('presence.teams.')) {
      return parsed.origin;
    }
  } catch {
    // Keep fallback if URL parsing fails
  }
  return fallbackBase ?? DEFAULT_PRESENCE_BASE_URL;
}

function tryExtractEndpointId(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
): string | null {
  const headerEndpoint = extractHeaderValue(input, init, 'x-ms-endpoint-id');
  if (headerEndpoint && headerEndpoint.trim().length > 0) {
    return headerEndpoint.trim();
  }
  const body = init?.body;
  if (typeof body !== 'string' || !body.includes('endpointId')) {
    return null;
  }
  try {
    const parsed = JSON.parse(body) as { endpointId?: unknown };
    return typeof parsed.endpointId === 'string' ? parsed.endpointId : null;
  } catch {
    return null;
  }
}

function rewriteIdleActivityInit(url: string, init?: RequestInit): RequestInit | undefined {
  if (!init || typeof init.body !== 'string') {
    return init;
  }
  if (!url.includes('/v1/me/reportmyactivity')) {
    return init;
  }
  if (!currentCallbacks.shouldForceActiveReport?.()) {
    return init;
  }
  try {
    const parsed = JSON.parse(init.body) as Record<string, unknown>;
    if (parsed.isActive === false) {
      return {
        ...init,
        body: JSON.stringify({
          ...parsed,
          isActive: true,
        }),
      };
    }
  } catch {
    return init;
  }
  return init;
}

function inspectPresencePayloadForCalls(payload: unknown): void {
  if (!payload || typeof payload !== 'object') {
    return;
  }
  const record = payload as Record<string, unknown>;
  const activity =
    typeof record.activity === 'string'
      ? record.activity
      : typeof (record.userNote as Record<string, unknown> | undefined)?.activity === 'string'
        ? String((record.userNote as Record<string, unknown>).activity)
        : null;

  if (activity) {
    currentCallbacks.onCallActivityChange?.(CALL_ACTIVITIES.has(activity));
  }
}

function hookDisplayMedia(targetWin: Window & typeof globalThis): void {
  const mediaDevices = targetWin.navigator?.mediaDevices;
  if (!mediaDevices || typeof mediaDevices.getDisplayMedia !== 'function') {
    return;
  }

  const originalGetDisplayMedia = mediaDevices.getDisplayMedia.bind(mediaDevices);
  mediaDevices.getDisplayMedia = async (constraints?: DisplayMediaStreamOptions) => {
    const stream = await originalGetDisplayMedia(constraints);
    trackScreenShareStream(stream);
    return stream;
  };
}

function trackScreenShareStream(stream: MediaStream): void {
  activeShareStreams += 1;
  currentCallbacks.onScreenShareChange?.(true);

  let streamClosed = false;
  const markEnded = (): void => {
    if (streamClosed) {
      return;
    }
    const anyLive = stream.getTracks().some((track) => track.readyState === 'live');
    if (anyLive) {
      return;
    }
    streamClosed = true;
    activeShareStreams = Math.max(0, activeShareStreams - 1);
    if (activeShareStreams === 0) {
      currentCallbacks.onScreenShareChange?.(false);
    }
  };

  for (const track of stream.getTracks()) {
    track.addEventListener('ended', markEnded);
    const originalStop = track.stop.bind(track);
    track.stop = () => {
      originalStop();
      markEnded();
    };
  }
}

export function installInterceptors(callbacks: InterceptorCallbacks = {}): void {
  currentCallbacks = {
    ...currentCallbacks,
    ...callbacks,
  };

  if (installed) {
    return;
  }
  installed = true;

  const targetWin = getTargetWindow();
  nativeFetchRef = targetWin.fetch.bind(targetWin);

  targetWin.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = extractRequestUrl(input);
    const bearer = extractBearerToken(input, init);

    if (bearer && isPresenceUrl(url)) {
      const endpointId =
        tryExtractEndpointId(input, init) ?? latestPresenceAuth?.endpointId ?? null;
      const sessionId =
        extractHeaderValue(input, init, 'x-ms-session-id') ?? latestPresenceAuth?.sessionId ?? null;
      const clientVersion =
        extractHeaderValue(input, init, 'x-ms-client-version') ??
        latestPresenceAuth?.clientVersion ??
        null;
      latestPresenceAuth = {
        token: bearer,
        baseUrl: derivePresenceBaseUrl(url, latestPresenceAuth?.baseUrl),
        endpointId,
        sessionId,
        clientVersion,
        capturedAt: Date.now(),
      };
      currentCallbacks.onPresenceToken?.(latestPresenceAuth);
    } else if (bearer && url.includes('graph.microsoft.com')) {
      latestGraphAuth = {
        token: bearer,
        capturedAt: Date.now(),
      };
      currentCallbacks.onGraphToken?.(latestGraphAuth);
    }

    const effectiveInit = rewriteIdleActivityInit(url, init);
    const fetchFn = nativeFetchRef ?? fetch;
    const response = await fetchFn(input, effectiveInit);

    if (
      response.status === 401 &&
      (isPresenceUrl(url) || url.includes('teams.') || url.includes('graph.microsoft.com'))
    ) {
      currentCallbacks.onAuthFailure?.(url, response.status);
    }

    if (response.ok && isWorkHoursUrl(url)) {
      response
        .clone()
        .json()
        .then((data: unknown) => {
          currentCallbacks.onWorkHoursPayload?.(url, data);
        })
        .catch(() => {
          // Ignore non-JSON bodies
        });
    } else if (response.ok && isPresenceUrl(url) && url.includes('/v1/presence')) {
      response
        .clone()
        .json()
        .then((data: unknown) => {
          inspectPresencePayloadForCalls(data);
        })
        .catch(() => {
          // Ignore non-JSON bodies
        });
    }

    return response;
  };

  hookDisplayMedia(targetWin);
}

export function getNativeFetch(): typeof fetch {
  if (nativeFetchRef) {
    return nativeFetchRef;
  }
  const targetWin = getTargetWindow();
  return targetWin.fetch.bind(targetWin);
}

export function getCapturedPresenceAuth(): CapturedPresenceAuth | null {
  return latestPresenceAuth;
}

export function getCapturedGraphAuth(): CapturedGraphAuth | null {
  return latestGraphAuth;
}

export function setCapturedAuthForTests(params: {
  presence?: CapturedPresenceAuth | null;
  graph?: CapturedGraphAuth | null;
  fetchImpl?: typeof fetch | null;
}): void {
  if ('presence' in params) {
    latestPresenceAuth = params.presence ?? null;
  }
  if ('graph' in params) {
    latestGraphAuth = params.graph ?? null;
  }
  if ('fetchImpl' in params) {
    nativeFetchRef = params.fetchImpl ?? null;
  }
}
