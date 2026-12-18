import { PRESENCE_STATUSES, type PresenceStatus } from '../types';

export interface CapturedPresenceAuth {
  token: string;
  baseUrl: string;
  endpointId: string | null;
  sessionId: string | null;
  clientVersion: string | null;
  source: 'fetch' | 'worker' | 'storage' | 'indexeddb';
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
  onCalendarEvents?: (url: string, payload: unknown) => void;
  onCallActivityChange?: (inCall: boolean) => void;
  onOwnPresenceObserved?: (availability: PresenceStatus, url: string) => void;
  onScreenShareChange?: (sharing: boolean) => void;
  onAuthFailure?: (url: string, status: number) => void;
}

export interface JwtMetadata {
  aud: string;
  scp: string;
  exp: number | null;
}

const FALLBACK_TEAMS_ORIGIN = 'https://teams.cloud.microsoft';
const DEFAULT_UPS_REGION = 'emea';

function getActiveTeamsOrigin(): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    const host = window.location.hostname;
    if (
      host.endsWith('teams.cloud.microsoft') ||
      host.endsWith('teams.microsoft.com') ||
      host.endsWith('teams.live.com')
    ) {
      return window.location.origin;
    }
  }
  return FALLBACK_TEAMS_ORIGIN;
}

function getDefaultPresenceBaseUrl(): string {
  return `${getActiveTeamsOrigin()}/ups/${DEFAULT_UPS_REGION}`;
}
const FRESH_TOKEN_TTL_MS = 10 * 60_000;
const EXPIRY_SAFETY_BUFFER_MS = 20_000;
const JWT_PATTERN = /eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}/g;
const UPS_URL_PATTERN = /https:\/\/teams\.(?:cloud\.microsoft|microsoft\.com)\/ups\/[a-z0-9-]+/i;
const ENDPOINT_ID_PATTERN =
  /"(?:endpointId|endpoint_id|clientEndpointId|x-ms-endpoint-id)"\s*:\s*"([0-9a-fA-F-]{32,36})"/i;

const CALL_ACTIVITIES = new Set([
  'InACall',
  'InAConferenceCall',
  'InAMeeting',
  'Presenting',
  'UrgentInterruptionsOnly',
]);

const NON_PRESENCE_AUDIENCES = [
  'loki.delve.office.com',
  'substrate.office.com',
  'outlook.office.com',
  'outlook.office365.com',
  'sharepoint.com',
  'onenote.com',
  'Cortana',
];

let installed = false;
let nativeFetchRef: typeof fetch | null = null;
let latestPresenceAuth: CapturedPresenceAuth | null = null;
let latestGraphAuth: CapturedGraphAuth | null = null;
let discoveredUpsBaseUrl: string | null = null;
let discoveredEndpointId: string | null = null;
let activeShareStreams = 0;
let idbScanInFlight = false;
let lastIdbScanAt = 0;
let lastWorkerHintScanAt = 0;
let currentCallbacks: InterceptorCallbacks = {};
const observedWorkers = new WeakSet<object>();

function getOptionalTargetWindow(): (Window & typeof globalThis) | null {
  if (typeof unsafeWindow !== 'undefined') {
    return unsafeWindow;
  }
  if (typeof window !== 'undefined') {
    return window;
  }
  return null;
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
  if (!raw?.startsWith('Bearer ')) {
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
    const parsed = new URL(url, getActiveTeamsOrigin());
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
  return fallbackBase ?? discoveredUpsBaseUrl ?? getDefaultPresenceBaseUrl();
}

function cleanBearerString(candidate: unknown): string | null {
  if (typeof candidate !== 'string') {
    return null;
  }
  const trimmed = candidate.trim().replace(/^Bearer\s+/i, '');
  if (trimmed.length < 24 || /\s/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export function decodeJwtMetadata(token: string): JwtMetadata {
  const parts = token.split('.');
  const payloadSegment = parts[1];
  if (parts.length < 2 || !payloadSegment) {
    return { aud: '', scp: '', exp: null };
  }
  try {
    const b64 = payloadSegment.replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
    const json = atob(`${b64}${pad}`);
    const parsed = JSON.parse(json) as {
      aud?: unknown;
      scp?: unknown;
      roles?: unknown;
      exp?: unknown;
    };
    const aud = typeof parsed.aud === 'string' ? parsed.aud.toLowerCase() : '';
    const scp =
      typeof parsed.scp === 'string'
        ? parsed.scp.toLowerCase()
        : Array.isArray(parsed.roles)
          ? parsed.roles.join(' ').toLowerCase()
          : '';
    const exp = typeof parsed.exp === 'number' && Number.isFinite(parsed.exp) ? parsed.exp : null;
    return { aud, scp, exp };
  } catch {
    return { aud: '', scp: '', exp: null };
  }
}

function isGraphAudience(aud: string): boolean {
  return aud.includes('graph.microsoft.com') || aud === '00000003-0000-0000-c000-000000000000';
}

function isGraphTokenUsable(auth: CapturedGraphAuth | null, nowMs = Date.now()): boolean {
  if (!auth) {
    return false;
  }
  const meta = decodeJwtMetadata(auth.token);
  return meta.exp === null || meta.exp * 1000 > nowMs + EXPIRY_SAFETY_BUFFER_MS;
}

export function scorePresenceJwt(token: string, contextHint = '', nowMs = Date.now()): number {
  const meta = decodeJwtMetadata(token);
  if (meta.exp !== null && meta.exp * 1000 <= nowMs + EXPIRY_SAFETY_BUFFER_MS) {
    return -1;
  }
  if (isGraphAudience(meta.aud)) {
    return -1;
  }
  for (const blocked of NON_PRESENCE_AUDIENCES) {
    if (meta.aud.includes(blocked.toLowerCase())) {
      return -1;
    }
  }

  const lowerHint = contextHint.toLowerCase();
  if (meta.aud.includes('presence.teams.')) {
    return 100;
  }
  if (
    meta.scp.includes('unifiedpresence') ||
    lowerHint.includes('presence.teams.') ||
    lowerHint.includes('unifiedpresence')
  ) {
    return 90;
  }
  if (
    meta.aud.includes('api.spaces.skype.com') ||
    meta.aud.includes('teams.microsoft.com') ||
    meta.aud.includes('teams.cloud.microsoft')
  ) {
    return 65;
  }
  if (meta.aud.length === 0 && (lowerHint.includes('presence') || lowerHint.includes('loki'))) {
    return 25;
  }
  if (meta.aud.length === 0 && lowerHint.includes('accesstoken')) {
    return 15;
  }
  return -1;
}

function inspectTextForHints(rawText: string): void {
  if (rawText.includes('/ups/')) {
    const upsMatch = UPS_URL_PATTERN.exec(rawText);
    if (upsMatch?.[0]) {
      discoveredUpsBaseUrl = upsMatch[0];
    }
  }
  if (/endpoint/i.test(rawText)) {
    const epMatch = ENDPOINT_ID_PATTERN.exec(rawText);
    if (epMatch?.[1]) {
      discoveredEndpointId = epMatch[1];
      if (latestPresenceAuth && !latestPresenceAuth.endpointId) {
        latestPresenceAuth = {
          ...latestPresenceAuth,
          endpointId: discoveredEndpointId,
        };
      }
    }
  }
}

function buildCapturedAuth(
  token: string,
  source: CapturedPresenceAuth['source'],
): CapturedPresenceAuth {
  return {
    token,
    baseUrl: latestPresenceAuth?.baseUrl ?? discoveredUpsBaseUrl ?? getDefaultPresenceBaseUrl(),
    endpointId: latestPresenceAuth?.endpointId ?? discoveredEndpointId ?? null,
    sessionId: latestPresenceAuth?.sessionId ?? null,
    clientVersion: latestPresenceAuth?.clientVersion ?? null,
    source,
    capturedAt: Date.now(),
  };
}

export function extractTokenFromStorageValue(key: string, rawValue: string): string | null {
  inspectTextForHints(rawValue);

  const lowerKey = key.toLowerCase();
  const looksLikeAuthEntry =
    lowerKey.includes('lokiauthtoken') ||
    lowerKey.includes('presence') ||
    lowerKey.includes('skype') ||
    lowerKey.includes('accesstoken') ||
    lowerKey.includes('auth') ||
    rawValue.includes('eyJ');

  if (!looksLikeAuthEntry) {
    return null;
  }

  const candidates = new Set<string>();
  const direct = cleanBearerString(rawValue);
  if (direct?.startsWith('eyJ')) {
    candidates.add(direct);
  }

  const matches = rawValue.match(JWT_PATTERN);
  if (matches) {
    for (const m of matches) {
      candidates.add(m);
    }
  }

  if (candidates.size === 0) {
    try {
      const parsed: unknown = JSON.parse(rawValue);
      if (parsed && typeof parsed === 'object') {
        const rec = parsed as Record<string, unknown>;
        for (const field of [rec.token, rec.accessToken, rec.access_token, rec.secret, rec.value]) {
          const cleaned = cleanBearerString(field);
          if (cleaned) {
            candidates.add(cleaned);
          }
        }
      }
    } catch {
      // Non-JSON storage value
    }
  }

  let bestToken: string | null = null;
  let bestScore = -1;
  const now = Date.now();
  const hint = `${key} ${rawValue.slice(0, 400)}`;

  for (const candidate of candidates) {
    const meta = decodeJwtMetadata(candidate);
    if (
      isGraphAudience(meta.aud) &&
      (meta.exp === null || meta.exp * 1000 > now + EXPIRY_SAFETY_BUFFER_MS) &&
      !isGraphTokenUsable(latestGraphAuth, now)
    ) {
      latestGraphAuth = { token: candidate, capturedAt: now };
      currentCallbacks.onGraphToken?.(latestGraphAuth);
    }

    const score = scorePresenceJwt(candidate, hint, now);
    if (score > bestScore) {
      bestScore = score;
      bestToken = candidate;
    }
  }

  return bestScore > 0 ? bestToken : null;
}

export function scanStorageForPresenceToken(
  storages: readonly (Storage | null | undefined)[],
): CapturedPresenceAuth | null {
  let bestToken: string | null = null;
  let bestScore = -1;
  const now = Date.now();

  for (const store of storages) {
    if (!store) {
      continue;
    }
    try {
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i);
        if (!key) {
          continue;
        }
        const val = store.getItem(key);
        if (!val) {
          continue;
        }
        const candidate = extractTokenFromStorageValue(key, val);
        if (!candidate) {
          continue;
        }
        const score = scorePresenceJwt(candidate, `${key} ${val.slice(0, 300)}`, now);
        if (score > bestScore) {
          bestScore = score;
          bestToken = candidate;
        }
      }
    } catch {
      // Storage access can throw in restricted contexts
    }
  }

  if (!bestToken || bestScore <= 0) {
    return null;
  }

  return buildCapturedAuth(bestToken, 'storage');
}

function inspectStructuredPayload(
  value: unknown,
  source: 'worker' | 'indexeddb',
  depth = 0,
): CapturedPresenceAuth | null {
  if (depth > 5 || value === null || value === undefined) {
    return null;
  }

  if (typeof value === 'string') {
    inspectTextForHints(value);
    if (!value.includes('eyJ')) {
      return null;
    }
    const matches = value.match(JWT_PATTERN);
    if (!matches) {
      return null;
    }
    let best: string | null = null;
    let bestScore = -1;
    const now = Date.now();
    for (const m of matches) {
      const meta = decodeJwtMetadata(m);
      if (
        isGraphAudience(meta.aud) &&
        (meta.exp === null || meta.exp * 1000 > now + EXPIRY_SAFETY_BUFFER_MS) &&
        !isGraphTokenUsable(latestGraphAuth, now)
      ) {
        latestGraphAuth = { token: m, capturedAt: now };
        currentCallbacks.onGraphToken?.(latestGraphAuth);
      }
      const score = scorePresenceJwt(m, value.slice(0, 300), now);
      if (score > bestScore) {
        bestScore = score;
        best = m;
      }
    }
    return best && bestScore >= 65 ? buildCapturedAuth(best, source) : null;
  }

  if (typeof value !== 'object') {
    return null;
  }
  if (
    value instanceof ArrayBuffer ||
    ArrayBuffer.isView(value) ||
    (typeof Blob !== 'undefined' && value instanceof Blob)
  ) {
    return null;
  }

  if (Array.isArray(value)) {
    const limit = Math.min(value.length, 25);
    for (let i = 0; i < limit; i++) {
      const found = inspectStructuredPayload(value[i], source, depth + 1);
      if (found) {
        return found;
      }
    }
    return null;
  }

  const record = value as Record<string, unknown>;
  const rawEp = record.endpointId ?? record.endpoint_id ?? record.clientEndpointId;
  if (typeof rawEp === 'string' && rawEp.length >= 16) {
    discoveredEndpointId = rawEp;
    if (latestPresenceAuth && !latestPresenceAuth.endpointId) {
      latestPresenceAuth = {
        ...latestPresenceAuth,
        endpointId: rawEp,
      };
    }
  }

  const keys = Object.keys(record);
  const limit = Math.min(keys.length, 30);
  for (let i = 0; i < limit; i++) {
    const k = keys[i];
    if (!k) {
      continue;
    }
    const found = inspectStructuredPayload(record[k], source, depth + 1);
    if (found) {
      return found;
    }
  }
  return null;
}

function isCurrentTokenUsable(nowMs = Date.now()): boolean {
  if (!latestPresenceAuth) {
    return false;
  }
  if (nowMs - latestPresenceAuth.capturedAt > FRESH_TOKEN_TTL_MS) {
    return false;
  }
  const meta = decodeJwtMetadata(latestPresenceAuth.token);
  if (meta.exp !== null && meta.exp * 1000 <= nowMs + 60_000) {
    return false;
  }
  return true;
}

function hasFreshHighConfidenceToken(): boolean {
  if (!latestPresenceAuth || !isCurrentTokenUsable()) {
    return false;
  }
  if (latestPresenceAuth.source === 'fetch') {
    return true;
  }
  return scorePresenceJwt(latestPresenceAuth.token) >= 90;
}

function hookWorkerMessaging(targetWin: Window & typeof globalThis): void {
  const workerProto = targetWin.Worker?.prototype as
    | {
        postMessage?: (this: Worker, message: unknown, optionsOrTransfer?: unknown) => void;
      }
    | undefined;
  const origPostMessage = workerProto?.postMessage;
  if (!workerProto || typeof origPostMessage !== 'function') {
    return;
  }

  workerProto.postMessage = function (
    this: Worker,
    message: unknown,
    optionsOrTransfer?: unknown,
  ): void {
    if (!observedWorkers.has(this)) {
      observedWorkers.add(this);
      this.addEventListener('message', (event: MessageEvent) => {
        const needsHints = discoveredEndpointId === null || discoveredUpsBaseUrl === null;
        const hasFresh = hasFreshHighConfidenceToken();
        if (hasFresh && !needsHints) {
          return;
        }
        if (hasFresh) {
          const now = Date.now();
          if (now - lastWorkerHintScanAt < 5_000) {
            return;
          }
          lastWorkerHintScanAt = now;
        }
        const captured = inspectStructuredPayload(event.data, 'worker');
        if (captured && !hasFreshHighConfidenceToken()) {
          latestPresenceAuth = captured;
          currentCallbacks.onPresenceToken?.(captured);
        }
      });
    }

    const needsOutHints = discoveredEndpointId === null || discoveredUpsBaseUrl === null;
    const hasFreshOut = hasFreshHighConfidenceToken();
    const canScanOut =
      !hasFreshOut || (needsOutHints && Date.now() - lastWorkerHintScanAt >= 5_000);
    if (canScanOut) {
      if (hasFreshOut) {
        lastWorkerHintScanAt = Date.now();
      }
      const captured = inspectStructuredPayload(message, 'worker');
      if (captured && !hasFreshHighConfidenceToken()) {
        latestPresenceAuth = captured;
        currentCallbacks.onPresenceToken?.(captured);
      }
    }

    if (optionsOrTransfer !== undefined) {
      origPostMessage.call(this, message, optionsOrTransfer);
      return;
    }
    origPostMessage.call(this, message);
  };
}

async function scanIndexedDbForToken(targetWin: Window & typeof globalThis): Promise<void> {
  if (idbScanInFlight || hasFreshHighConfidenceToken()) {
    return;
  }
  const now = Date.now();
  if (now - lastIdbScanAt < 15_000) {
    return;
  }
  const idb = targetWin.indexedDB;
  if (!idb || typeof idb.databases !== 'function') {
    return;
  }

  idbScanInFlight = true;
  lastIdbScanAt = now;

  try {
    const databases = await idb.databases();
    const candidates = databases
      .filter((d) => Boolean(d.name))
      .sort((a, b) => {
        const aAuth = /auth|msal|token|identity|teams/i.test(a.name ?? '') ? 0 : 1;
        const bAuth = /auth|msal|token|identity|teams/i.test(b.name ?? '') ? 0 : 1;
        return aAuth - bAuth;
      })
      .slice(0, 6);

    for (const dbInfo of candidates) {
      if (!dbInfo.name || hasFreshHighConfidenceToken()) {
        continue;
      }
      const found = await readTokensFromSingleDb(idb, dbInfo.name);
      if (found) {
        latestPresenceAuth = found;
        currentCallbacks.onPresenceToken?.(found);
        return;
      }
    }
  } catch {
    // IndexedDB enumeration can fail in private browsing contexts
  } finally {
    idbScanInFlight = false;
  }
}

function readTokensFromSingleDb(
  idb: IDBFactory,
  dbName: string,
): Promise<CapturedPresenceAuth | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val: CapturedPresenceAuth | null, db?: IDBDatabase): void => {
      if (settled) {
        return;
      }
      settled = true;
      try {
        db?.close();
      } catch {
        // Ignore close errors
      }
      resolve(val);
    };

    try {
      const req = idb.open(dbName);
      req.onerror = () => finish(null);
      req.onupgradeneeded = () => {
        // Do not create new schemas; abort upgrade immediately
        req.transaction?.abort();
        finish(null);
      };
      req.onsuccess = () => {
        const db = req.result;
        const storeNames = Array.from(db.objectStoreNames).slice(0, 8);
        if (storeNames.length === 0) {
          finish(null, db);
          return;
        }

        let pending = storeNames.length;
        for (const storeName of storeNames) {
          try {
            const tx = db.transaction(storeName, 'readonly');
            const store = tx.objectStore(storeName);
            const getAllReq = store.getAll(undefined, 80);
            getAllReq.onsuccess = () => {
              const found = inspectStructuredPayload(getAllReq.result, 'indexeddb');
              if (found) {
                finish(found, db);
                return;
              }
              pending -= 1;
              if (pending <= 0) {
                finish(null, db);
              }
            };
            getAllReq.onerror = () => {
              pending -= 1;
              if (pending <= 0) {
                finish(null, db);
              }
            };
          } catch {
            pending -= 1;
            if (pending <= 0) {
              finish(null, db);
            }
          }
        }
      };
    } catch {
      finish(null);
    }
  });
}

export function tryCaptureTokenFromBrowserStorage(targetWin?: Window): CapturedPresenceAuth | null {
  if (hasFreshHighConfidenceToken()) {
    return latestPresenceAuth;
  }
  if (!isCurrentTokenUsable()) {
    latestPresenceAuth = null;
  }
  const win = (targetWin ?? getOptionalTargetWindow()) as (Window & typeof globalThis) | null;
  if (!win) {
    return latestPresenceAuth;
  }

  let sessionStore: Storage | null = null;
  let localStore: Storage | null = null;
  try {
    sessionStore = win.sessionStorage;
  } catch {
    sessionStore = null;
  }
  try {
    localStore = win.localStorage;
  } catch {
    localStore = null;
  }

  const found = scanStorageForPresenceToken([sessionStore, localStore]);
  if (found) {
    const existingScore = latestPresenceAuth ? scorePresenceJwt(latestPresenceAuth.token) : -1;
    const foundScore = scorePresenceJwt(found.token);
    if (!latestPresenceAuth || foundScore >= existingScore) {
      latestPresenceAuth = found;
      currentCallbacks.onPresenceToken?.(found);
    }
  }

  if (!hasFreshHighConfidenceToken()) {
    void scanIndexedDbForToken(win);
  }
  return latestPresenceAuth;
}

export function invalidateCapturedPresenceAuth(): void {
  latestPresenceAuth = null;
}

export function revalidateCapturedPresenceAuth(nowMs = Date.now()): CapturedPresenceAuth | null {
  if (latestPresenceAuth && !isCurrentTokenUsable(nowMs)) {
    latestPresenceAuth = null;
  }
  return tryCaptureTokenFromBrowserStorage();
}

export function hasConfirmedUpsBaseUrl(): boolean {
  return discoveredUpsBaseUrl !== null || latestPresenceAuth?.source === 'fetch';
}

export function setDiscoveredUpsBaseUrl(baseUrl: string): void {
  const clean = baseUrl.replace(/\/+$/, '');
  discoveredUpsBaseUrl = clean;
  if (latestPresenceAuth) {
    latestPresenceAuth = {
      ...latestPresenceAuth,
      baseUrl: clean,
    };
  }
}

function tryExtractEndpointId(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
): string | null {
  const headerEndpoint = extractHeaderValue(input, init, 'x-ms-endpoint-id')?.trim();
  if (headerEndpoint) {
    return headerEndpoint;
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

function rewriteIdleActivityBody(rawBody: string): string | null {
  try {
    const parsed = JSON.parse(rawBody) as Record<string, unknown>;
    if (parsed.isActive === false) {
      return JSON.stringify({
        ...parsed,
        isActive: true,
      });
    }
  } catch {
    return null;
  }
  return null;
}

async function rewriteIdleActivityRequest(
  url: string,
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<{ input: RequestInfo | URL; init: RequestInit | undefined }> {
  if (!url.includes('/v1/me/reportmyactivity') || !currentCallbacks.shouldForceActiveReport?.()) {
    return { input, init };
  }
  if (init && typeof init.body === 'string') {
    const rewritten = rewriteIdleActivityBody(init.body);
    if (rewritten !== null) {
      return { input, init: { ...init, body: rewritten } };
    }
    return { input, init };
  }
  if (typeof Request !== 'undefined' && input instanceof Request && init?.body === undefined) {
    try {
      const rawText = await input.clone().text();
      const rewritten = rewriteIdleActivityBody(rawText);
      if (rewritten !== null) {
        return { input: new Request(input, { body: rewritten }), init };
      }
    } catch {
      return { input, init };
    }
  }
  return { input, init };
}

function isOwnPresenceEndpoint(url: string): boolean {
  return url.includes('/v1/me/presence') || url.includes('/v1/me/forceavailability');
}

function inspectOwnPresencePayload(url: string, payload: unknown): void {
  if (
    !isOwnPresenceEndpoint(url) ||
    !payload ||
    typeof payload !== 'object' ||
    Array.isArray(payload)
  ) {
    return;
  }
  const availability = (payload as Record<string, unknown>).availability;
  if (
    typeof availability === 'string' &&
    PRESENCE_STATUSES.includes(availability as PresenceStatus)
  ) {
    currentCallbacks.onOwnPresenceObserved?.(availability as PresenceStatus, url);
  }
}

function inspectPresencePayloadForCalls(payload: unknown): void {
  if (!payload || typeof payload !== 'object') {
    return;
  }
  const record = payload as Record<string, unknown>;
  const userNote = record.userNote as Record<string, unknown> | undefined;
  const activity =
    typeof record.activity === 'string'
      ? record.activity
      : typeof userNote?.activity === 'string'
        ? userNote.activity
        : null;

  if (activity) {
    currentCallbacks.onCallActivityChange?.(CALL_ACTIVITIES.has(activity));
  }
}

function hookDisplayMedia(targetWin: Window & typeof globalThis): void {
  const mediaDevices = targetWin.navigator?.mediaDevices;
  if (typeof mediaDevices?.getDisplayMedia !== 'function') {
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

  const targetWin = getOptionalTargetWindow();
  if (typeof targetWin?.fetch !== 'function') {
    return;
  }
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
      const baseUrl = derivePresenceBaseUrl(url, latestPresenceAuth?.baseUrl);
      discoveredUpsBaseUrl = baseUrl;
      if (endpointId) {
        discoveredEndpointId = endpointId;
      }
      latestPresenceAuth = {
        token: bearer,
        baseUrl,
        endpointId,
        sessionId,
        clientVersion,
        source: 'fetch',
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

    const effective = await rewriteIdleActivityRequest(url, input, init);
    const fetchFn = nativeFetchRef ?? fetch;
    const response = await fetchFn(effective.input, effective.init);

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
    } else if (response.ok && url.toLowerCase().includes('calendarview')) {
      response
        .clone()
        .json()
        .then((data: unknown) => {
          currentCallbacks.onCalendarEvents?.(url, data);
        })
        .catch(() => {
          // Ignore non-JSON bodies
        });
    } else if (
      response.ok &&
      isPresenceUrl(url) &&
      (url.includes('/v1/presence') || isOwnPresenceEndpoint(url))
    ) {
      response
        .clone()
        .json()
        .then((data: unknown) => {
          inspectPresencePayloadForCalls(data);
          inspectOwnPresencePayload(url, data);
        })
        .catch(() => {
          // Ignore non-JSON bodies
        });
    }

    return response;
  };

  hookWorkerMessaging(targetWin);
  hookDisplayMedia(targetWin);

  tryCaptureTokenFromBrowserStorage(targetWin);
  targetWin.setTimeout(() => {
    tryCaptureTokenFromBrowserStorage(targetWin);
  }, 2500);
}

export function getNativeFetch(): typeof fetch {
  if (nativeFetchRef) {
    return nativeFetchRef;
  }
  const targetWin = getOptionalTargetWindow();
  if (typeof targetWin?.fetch === 'function') {
    return targetWin.fetch.bind(targetWin);
  }
  return globalThis.fetch.bind(globalThis);
}

export function getCapturedPresenceAuth(): CapturedPresenceAuth | null {
  return latestPresenceAuth;
}

export function invalidateCapturedGraphAuth(): void {
  latestGraphAuth = null;
}

export function getCapturedGraphAuth(): CapturedGraphAuth | null {
  if (latestGraphAuth && !isGraphTokenUsable(latestGraphAuth)) {
    latestGraphAuth = null;
  }
  return latestGraphAuth;
}

export function setCapturedAuthForTests(params: {
  presence?: CapturedPresenceAuth | null;
  graph?: CapturedGraphAuth | null;
  fetchImpl?: typeof fetch | null;
}): void {
  if ('presence' in params) {
    latestPresenceAuth = params.presence ?? null;
    if (params.presence === null) {
      discoveredUpsBaseUrl = null;
      discoveredEndpointId = null;
    }
  }
  if ('graph' in params) {
    latestGraphAuth = params.graph ?? null;
  }
  if ('fetchImpl' in params) {
    nativeFetchRef = params.fetchImpl ?? null;
  }
}
