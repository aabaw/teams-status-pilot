import { gmGet, gmSet } from '../storage/gmBridge';
import { getPilotStore, recordSessionDiagnostic } from '../storage/store';
import type { SessionDiagnosticEvent, SessionGuardConfig } from '../types';
import {
  hasActiveMediaDeviceStream,
  hasConfirmedRealCallMedia,
  isFlightProxyHostname,
  isGraphHostname,
  isPresenceHostname,
  isTeamsOriginHost,
  parseHttpUrl,
} from './interceptor';

export const SESSION_RETRY_HISTORY_KEY = 'tsp_session_retry_history_v1';
export const SESSION_PENDING_HANDOFF_KEY = 'tsp_session_handoff_ts_v1';
export const SESSION_HANDOFF_CONSUMED_KEY = 'tsp_session_handoff_consumed_ts_v1';
export const SESSION_LAST_STORM_RELOAD_KEY = 'tsp_session_storm_reload_ts_v1';

const ONE_HOUR_MS = 3_600_000;
const HANDOFF_VALIDITY_MS = 5 * 60_000;
const AUTH_BURST_WINDOW_MS = 2 * 60_000;
const CORE_REPEAT_WINDOW_MS = 10 * 60_000;
const DEFAULT_STORM_GRACE_MS = 12_000;
const DEFAULT_CALL_END_SETTLE_MS = 2_000;
const STORM_RELOAD_COOLDOWN_MS = 120_000;

export type AuthEndpointCategory =
  | 'authz'
  | 'cookie'
  | 'registrar'
  | 'presence'
  | 'settings'
  | 'flightproxy'
  | 'teams-other'
  | 'graph';

export interface AuthEndpointClassification {
  category: AuthEndpointCategory;
  isCore: boolean;
}

export interface SessionGuardOptions {
  isInRealCall?: () => boolean;
  reloadPage?: () => void;
  stormGraceMs?: number;
  callEndSettleMs?: number;
  now?: () => number;
}

interface PendingRecovery {
  reason: 'timeout-dialog' | 'auth-storm';
  detectedAt: number;
  deferredLogged: boolean;
}

interface ActiveWatchHooks {
  onAuthFailure: (url: string, status: number) => void;
  onAuthSuccess: (url: string) => void;
  onRealCallChange: (inCall: boolean) => void;
}

let activeWatchHooks: ActiveWatchHooks | null = null;

const TIMEOUT_TEXT_PATTERNS: readonly RegExp[] = [
  // en
  /session\s+(has\s+)?expired/i,
  /session\s+(has\s+)?timed\s+out/i,
  /sign\s+(back\s+)?in\s+again/i,
  /re-?sign\s+in/i,
  /we\s+couldn['’]?t\s+sign\s+you\s+in/i,
  /need\s+to\s+sign\s+in/i,
  /please\s+sign\s+in/i,
  /you\s+(have\s+been\s+)?signed\s+out/i,
  /log\s+in\s+again/i,
  /authentication\s+(expired|required)/i,
  /refresh\s+your\s+session/i,
  // de
  /sitzung\s+(ist\s+)?abgelaufen/i,
  /erneut\s+anmelden/i,
  /anmeldung\s+(abgelaufen|erforderlich)/i,
  /sitzung\s+aktualisieren/i,
  // es
  /sesi[óo]n\s+(ha\s+)?(expirado|caducado)/i,
  /vuelva\s+a\s+iniciar\s+sesi[óo]n/i,
  /iniciar\s+sesi[óo]n\s+de\s+nuevo/i,
  /autenticaci[óo]n\s+(expirada|necesaria|requerida)/i,
  /actualizar\s+(la\s+)?sesi[óo]n/i,
  // fr
  /session\s+(a\s+)?expir[ée]/i,
  /reconnectez-vous/i,
  /se\s+reconnecter/i,
  /authentification\s+(expir[ée]e|requise)/i,
  /actualiser\s+(votre|la)\s+session/i,
  // it
  /sessione\s+scaduta/i,
  /accedi\s+di\s+nuovo/i,
  /esegui\s+nuovamente\s+l['’]?accesso/i,
  /non\s+[èe]\s+stato\s+possibile\s+accedere/i,
  /autenticazione\s+(scaduta|richiesta)/i,
  /aggiorna\s+la\s+sessione/i,
  // pt
  /sess[ãa]o\s+(foi\s+)?expir(ou|ada)/i,
  /inicie\s+sess[ãa]o\s+novamente/i,
  /entrar\s+novamente/i,
  /autentica[çc][ãa]o\s+(expirada|necess[áa]ria)/i,
  /atualizar\s+(a\s+)?sess[ãa]o/i,
];

const SIGN_IN_CTA_PATTERNS: readonly RegExp[] = [
  // en
  /^sign\s*in$/i,
  /^sign\s*(back\s*)?in\s*again$/i,
  /^reconnect$/i,
  /^refresh$/i,
  /^reload$/i,
  /^try\s*again$/i,
  /^continue$/i,
  // de
  /^anmelden$/i,
  /^erneut\s+anmelden$/i,
  /^neu\s+verbinden$/i,
  /^aktualisieren$/i,
  /^neu\s+laden$/i,
  /^erneut\s+versuchen$/i,
  /^weiter$/i,
  // es
  /^iniciar\s+sesi[óo]n$/i,
  /^volver\s+a\s+iniciar\s+sesi[óo]n$/i,
  /^reconectar$/i,
  /^actualizar$/i,
  /^recargar$/i,
  /^reintentar$/i,
  /^continuar$/i,
  // fr
  /^se\s+connecter$/i,
  /^se\s+reconnecter$/i,
  /^reconnecter$/i,
  /^actualiser$/i,
  /^recharger$/i,
  /^r[ée]essayer$/i,
  /^continuer$/i,
  // it
  /^accedi$/i,
  /^accedi\s+di\s+nuovo$/i,
  /^riconnetti$/i,
  /^aggiorna$/i,
  /^ricarica$/i,
  /^riprova$/i,
  /^continua$/i,
  // pt
  /^entrar$/i,
  /^iniciar\s+sess[ãa]o$/i,
  /^tentar\s+novamente$/i,
  /^recarregar$/i,
];

const EXPLICIT_HANGUP_SELECTOR = [
  'button[data-tid="hangup-main-btn"]',
  'button[data-tid="hangup-button"]',
  'button[data-tid="call-hangup"]',
  'button[data-tid*="hangup"]',
  'button#hangup-button',
].join(', ');

const CALL_TIMER_SELECTOR = '[data-tid="call-duration"], [data-tid="calling-timer"]';

const CALL_CONTAINER_SELECTOR = [
  '[data-tid*="calling-controls"]',
  '[data-tid*="call-controls"]',
  '[data-tid*="meeting-stage"]',
  '[data-tid*="calling-screen"]',
  '[data-tid*="topbar-calling"]',
  '#calling-controls',
].join(', ');

const SCOPED_LEAVE_PATTERNS: readonly RegExp[] = [
  /^leave$/i,
  /^hang\s*up$/i,
  /^end\s*call$/i,
  /^leave\s*(call|meeting)$/i,
  /^verlassen$/i,
  /^auflegen$/i,
  /^anruf\s*beenden$/i,
  /^salir(\s+de\s+la\s+(llamada|reuni[óo]n))?$/i,
  /^colgar$/i,
  /^finalizar\s*llamada$/i,
  /^quitter(\s+(l['’]appel|la\s+r[ée]union))?$/i,
  /^raccrocher$/i,
  /^abbandona(\s+(chiamata|riunione))?$/i,
  /^riattacca$/i,
  /^termina\s*chiamata$/i,
  /^sair(\s+da\s+(chamada|reuni[ãa]o))?$/i,
  /^desligar$/i,
  /^encerrar\s*chamada$/i,
];

const UNAMBIGUOUS_HANGUP_PATTERNS: readonly RegExp[] = [
  /^hang\s*up$/i,
  /^end\s*call$/i,
  /^leave\s*(this\s*)?(call|meeting)$/i,
  /^auflegen$/i,
  /^anruf\s*beenden$/i,
  /^besprechung\s*verlassen$/i,
  /^colgar$/i,
  /^finalizar\s*llamada$/i,
  /^salir\s+de\s+la\s+(llamada|reuni[óo]n)$/i,
  /^raccrocher$/i,
  /^quitter\s+(l['’]appel|la\s+r[ée]union)$/i,
  /^riattacca$/i,
  /^termina\s*chiamata$/i,
  /^abbandona\s*(la\s*)?(chiamata|riunione)$/i,
  /^desligar$/i,
  /^encerrar\s*chamada$/i,
  /^sair\s+da\s+(chamada|reuni[ãa]o)$/i,
];

const KMSI_BODY_CUE_PATTERNS: readonly RegExp[] = [
  /stay\s+signed\s+in\?/i,
  /angemeldet\s+bleiben\?/i,
  /mantener\s+la\s+sesi[óo]n\s+iniciada/i,
  /rester\s+connect[ée]/i,
  /rimanere\s+conness/i,
  /continuar\s+conectado/i,
  /manter\s+sess[ãa]o\s+iniciada/i,
];

const PREJOIN_OR_SETTINGS_SELECTOR = [
  '[data-tid="prejoin-join-button"]',
  '[data-tid="prejoin-screen"]',
  '[data-tid="device-settings"]',
  '[data-tid="settings-dialog"]',
].join(', ');

const AUTH_DIALOG_CONTAINER_SELECTOR = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="alert"]',
  'dialog',
  '[data-tid*="error"]',
  '[data-tid*="auth"]',
  '[data-tid*="signin"]',
  '[data-tid*="reauth"]',
  '[data-tid*="session"]',
  '.fui-DialogSurface',
  '.fui-MessageBar',
].join(', ');

const MFA_SELECTOR = [
  '#idDiv_SAOTCAS_Description',
  '#idTxtBx_SAOTCC_OTC',
  '#idDiv_SAOTCS_Proofs',
  'input[name="otc"]',
].join(', ');

function isElementVisible(el: HTMLElement): boolean {
  if (el.hidden || el.getAttribute('aria-hidden') === 'true') {
    return false;
  }
  if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0) {
    return false;
  }
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') {
      return false;
    }
  }
  return true;
}

export function sanitizeHtmlSnapshot(rawHtml: string, maxLength = 1600): string {
  const redacted = rawHtml
    // Redact Bearer / JWT strings
    .replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[REDACTED_JWT]')
    // Redact email addresses
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]')
    // Redact URL query parameters
    .replace(/(https?:\/\/[^\s"'<>?]+)\?[^\s"'<>]*/g, '$1?[REDACTED_QUERY]')
    // Redact Skype / Teams user MRIs and UUIDs
    .replace(/\b8:(?:orgid|live|teamsvisitor|acs):[A-Za-z0-9-]+/gi, '[REDACTED_MRI]')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '[REDACTED_ID]')
    // Redact middle-tier partition identifiers
    .replace(/(\/api\/mt\/part\/)[^/"'\s<>]+/gi, '$1[REDACTED_REGION]')
    // Redact value="..." attributes
    .replace(/\bvalue="[^"]*"/gi, 'value="[REDACTED]"')
    // Collapse excess whitespace
    .replace(/\s+/g, ' ')
    .trim();

  return redacted.length > maxLength ? `${redacted.slice(0, maxLength)}...` : redacted;
}

export function redactDiagnosticUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const cleanPath = parsed.pathname
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]')
      .replace(/\b8:(?:orgid|live|teamsvisitor|acs):[^/?#]+/gi, '[REDACTED_MRI]')
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '[REDACTED_ID]')
      .replace(/(\/api\/mt\/part\/)[^/]+/i, '$1[REDACTED_REGION]')
      .replace(/(\/ep\/)[^/]+/i, '$1[REDACTED_EP]')
      .replace(/(\/conv\/)[^/]+/i, '$1[REDACTED_CONV]');
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return url.split('?')[0] ?? url;
  }
}

export function classifyAuthEndpoint(url: string): AuthEndpointClassification | null {
  const baseOrigin =
    typeof window !== 'undefined' && window.location?.origin ? window.location.origin : undefined;
  const parsed = parseHttpUrl(url, baseOrigin);
  if (!parsed) {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname.toLowerCase();

  if (isGraphHostname(host)) {
    return { category: 'graph', isCore: false };
  }
  if (isTeamsOriginHost(host) && path.includes('/api/authsvc/') && path.includes('/authz')) {
    return { category: 'authz', isCore: true };
  }
  if (isTeamsOriginHost(host) && path.includes('/cookiev2')) {
    return { category: 'cookie', isCore: true };
  }
  if (isTeamsOriginHost(host) && path.includes('/registrar/') && path.includes('/registrations')) {
    return { category: 'registrar', isCore: true };
  }
  if (
    isTeamsOriginHost(host) &&
    (path.includes('/ups/') || isPresenceHostname(host)) &&
    !path.includes('/reportmyactivity')
  ) {
    return { category: 'presence', isCore: true };
  }
  if (isTeamsOriginHost(host) && path.includes('/me/settings/')) {
    return { category: 'settings', isCore: false };
  }
  if (isFlightProxyHostname(host)) {
    return { category: 'flightproxy', isCore: false };
  }
  if (isTeamsOriginHost(host)) {
    return { category: 'teams-other', isCore: false };
  }
  return null;
}

export function isTeamsAuthRedirectUrl(href: string): boolean {
  const parsed = parseHttpUrl(href);
  if (!parsed) {
    return false;
  }
  for (const key of ['redirect_uri', 'ru', 'wreply', 'post_logout_redirect_uri']) {
    const target = parsed.searchParams.get(key);
    if (!target) {
      continue;
    }
    const targetUrl = parseHttpUrl(target);
    if (targetUrl && isTeamsOriginHost(targetUrl.hostname)) {
      return true;
    }
  }
  return false;
}

export function isOnPrejoinOrSettingsView(root: ParentNode): boolean {
  const matches = root.querySelectorAll<HTMLElement>(PREJOIN_OR_SETTINGS_SELECTOR);
  for (const el of matches) {
    if (isElementVisible(el)) {
      return true;
    }
  }
  return false;
}

export function hasActiveCallDomControls(root: ParentNode): boolean {
  for (const el of root.querySelectorAll<HTMLElement>(EXPLICIT_HANGUP_SELECTOR)) {
    if (isElementVisible(el)) {
      return true;
    }
  }

  for (const el of root.querySelectorAll<HTMLElement>(CALL_TIMER_SELECTOR)) {
    if (isElementVisible(el)) {
      return true;
    }
  }

  for (const container of root.querySelectorAll<HTMLElement>(CALL_CONTAINER_SELECTOR)) {
    if (!isElementVisible(container)) {
      continue;
    }
    for (const btn of container.querySelectorAll<HTMLElement>('button, [role="button"]')) {
      if (!isElementVisible(btn)) {
        continue;
      }
      const label = (btn.getAttribute('aria-label') ?? btn.textContent ?? '').trim();
      if (SCOPED_LEAVE_PATTERNS.some((re) => re.test(label))) {
        return true;
      }
    }
  }

  for (const btn of root.querySelectorAll<HTMLElement>('button[aria-label]')) {
    if (!isElementVisible(btn)) {
      continue;
    }
    const label = (btn.getAttribute('aria-label') ?? '').trim();
    if (UNAMBIGUOUS_HANGUP_PATTERNS.some((re) => re.test(label))) {
      return true;
    }
  }

  return false;
}

export function isInRealConnectedCall(root: ParentNode = document, nowMs = Date.now()): boolean {
  if (hasActiveCallDomControls(root)) {
    return true;
  }
  if (hasConfirmedRealCallMedia(nowMs)) {
    return true;
  }
  if (hasActiveMediaDeviceStream() && !isOnPrejoinOrSettingsView(root)) {
    return true;
  }
  return false;
}

export function canAttemptAutoRecovery(
  maxRetriesPerHour: number,
  now = Date.now(),
): { allowed: boolean; attemptsLastHour: number } {
  const history = gmGet<number[]>(SESSION_RETRY_HISTORY_KEY, []);
  const recent = (Array.isArray(history) ? history : []).filter((ts) => now - ts < ONE_HOUR_MS);
  return {
    allowed: recent.length < maxRetriesPerHour,
    attemptsLastHour: recent.length,
  };
}

export function recordRecoveryAttempt(now = Date.now()): void {
  const history = gmGet<number[]>(SESSION_RETRY_HISTORY_KEY, []);
  const recent = (Array.isArray(history) ? history : []).filter((ts) => now - ts < ONE_HOUR_MS);
  recent.push(now);
  gmSet(SESSION_RETRY_HISTORY_KEY, recent);
  gmSet(SESSION_PENDING_HANDOFF_KEY, now);
}

function canReloadForAuthStorm(now: number): boolean {
  const lastReloadAt = gmGet<number>(SESSION_LAST_STORM_RELOAD_KEY, 0);
  if (!Number.isFinite(lastReloadAt) || lastReloadAt <= 0) {
    return true;
  }
  return now - lastReloadAt >= STORM_RELOAD_COOLDOWN_MS;
}

export function findTeamsTimeoutAction(root: ParentNode): {
  dialog: HTMLElement;
  button: HTMLElement;
  matchedText: string;
} | null {
  const containers = root.querySelectorAll<HTMLElement>(AUTH_DIALOG_CONTAINER_SELECTOR);

  for (const dialog of containers) {
    if (!isElementVisible(dialog)) {
      continue;
    }
    const text = (dialog.textContent ?? '').trim();
    if (text.length === 0 || text.length > 1200) {
      continue;
    }
    const matchedPattern = TIMEOUT_TEXT_PATTERNS.find((regex) => regex.test(text));
    if (!matchedPattern) {
      continue;
    }

    const controls = dialog.querySelectorAll<HTMLElement>(
      'button, a[role="button"], [role="button"]',
    );
    for (const ctrl of controls) {
      if (!isElementVisible(ctrl)) {
        continue;
      }
      const isDisabled =
        (ctrl as HTMLButtonElement).disabled === true ||
        ctrl.getAttribute('aria-disabled') === 'true';
      if (isDisabled) {
        continue;
      }
      const label = (ctrl.textContent ?? ctrl.getAttribute('aria-label') ?? '').trim();
      if (SIGN_IN_CTA_PATTERNS.some((cta) => cta.test(label))) {
        return {
          dialog,
          button: ctrl,
          matchedText: label,
        };
      }
    }
  }

  return null;
}

function captureVisibleAuthDiagnostics(root: ParentNode): string | undefined {
  for (const el of root.querySelectorAll<HTMLElement>(AUTH_DIALOG_CONTAINER_SELECTOR)) {
    if (!isElementVisible(el)) {
      continue;
    }
    const text = (el.textContent ?? '').trim();
    if (text.length > 0 && text.length <= 1200) {
      return sanitizeHtmlSnapshot(el.outerHTML);
    }
  }
  return undefined;
}

function handleTeamsSessionWatch(
  getConfig: () => SessionGuardConfig,
  options: SessionGuardOptions = {},
): () => void {
  const nowFn = options.now ?? Date.now;
  const isInCallFn = options.isInRealCall ?? (() => isInRealConnectedCall(document, nowFn()));
  const reloadFn = options.reloadPage ?? (() => window.location.reload());
  const stormGraceMs = options.stormGraceMs ?? DEFAULT_STORM_GRACE_MS;
  const callEndSettleMs = options.callEndSettleMs ?? DEFAULT_CALL_END_SETTLE_MS;

  let cooldownUntil = 0;
  let clickTimerId: number | null = null;
  let stormTimerId: number | null = null;
  let callEndTimerId: number | null = null;
  let pendingRecovery: PendingRecovery | null = null;

  const failureTimestamps: Array<{ ts: number; category: AuthEndpointCategory; isCore: boolean }> =
    [];
  const failingCoreCategories = new Map<AuthEndpointCategory, number>();

  const clearTimer = (id: number | null): null => {
    if (id !== null) {
      window.clearTimeout(id);
    }
    return null;
  };

  const pruneFailures = (now: number): void => {
    const cutoff = now - CORE_REPEAT_WINDOW_MS;
    while (failureTimestamps.length > 0 && (failureTimestamps[0]?.ts ?? 0) < cutoff) {
      failureTimestamps.shift();
    }
    for (const [cat, ts] of failingCoreCategories.entries()) {
      if (now - ts > CORE_REPEAT_WINDOW_MS) {
        failingCoreCategories.delete(cat);
      }
    }
  };

  const hasSustainedCoreAuthFailure = (now: number): boolean => {
    pruneFailures(now);
    if (failingCoreCategories.size === 0) {
      return false;
    }
    const burstCutoff = now - AUTH_BURST_WINDOW_MS;
    const recentBurstCount = failureTimestamps.filter((item) => item.ts >= burstCutoff).length;
    if (recentBurstCount >= 2) {
      return true;
    }
    for (const [cat] of failingCoreCategories.entries()) {
      const catRepeats = failureTimestamps.filter((item) => item.category === cat).length;
      if (catRepeats >= 2) {
        return true;
      }
    }
    return false;
  };

  const logDiag = (
    event: SessionDiagnosticEvent,
    summary: string,
    sanitizedHtml?: string,
  ): void => {
    const config = getConfig();
    if (!config.captureDiagnostics) {
      return;
    }
    recordSessionDiagnostic({
      timestamp: nowFn(),
      host: window.location.hostname,
      event,
      summary,
      ...(sanitizedHtml ? { sanitizedHtml } : {}),
    });
  };

  const deferForActiveCall = (reason: PendingRecovery['reason'], detail: string): void => {
    const now = nowFn();
    if (!pendingRecovery) {
      pendingRecovery = { reason, detectedAt: now, deferredLogged: false };
    } else if (reason === 'timeout-dialog') {
      pendingRecovery.reason = 'timeout-dialog';
    }
    if (!pendingRecovery.deferredLogged) {
      pendingRecovery.deferredLogged = true;
      logDiag('deferred-during-call', detail);
    }
    clickTimerId = clearTimer(clickTimerId);
    stormTimerId = clearTimer(stormTimerId);
    callEndTimerId = clearTimer(callEndTimerId);
  };

  const triggerStormReload = (): void => {
    const now = nowFn();
    const config = getConfig();
    if (!config.autoRecoverSession) {
      return;
    }
    if (isInCallFn()) {
      deferForActiveCall(
        'auth-storm',
        'Auth 401 failure detected during active call - deferring reload until call ends',
      );
      return;
    }

    const found = findTeamsTimeoutAction(document);
    if (found) {
      executeModalClick(found);
      return;
    }

    if (!hasSustainedCoreAuthFailure(now)) {
      pendingRecovery = null;
      return;
    }

    if (!canReloadForAuthStorm(now)) {
      return;
    }

    const budget = canAttemptAutoRecovery(config.maxAutoRetriesPerHour, now);
    if (!budget.allowed) {
      logDiag(
        'loop-guard-paused',
        `Paused auto sign-in after ${budget.attemptsLastHour} attempts in the past hour`,
      );
      pendingRecovery = null;
      return;
    }

    pendingRecovery = null;
    recordRecoveryAttempt(now);
    gmSet(SESSION_LAST_STORM_RELOAD_KEY, now);
    logDiag(
      'auth-storm-reload',
      'Reloading Teams after sustained core HTTP 401 failures (no active call)',
      captureVisibleAuthDiagnostics(document),
    );
    reloadFn();
  };

  const executeModalClick = (
    found: NonNullable<ReturnType<typeof findTeamsTimeoutAction>>,
  ): void => {
    const now = nowFn();
    const config = getConfig();
    if (!config.autoRecoverSession) {
      return;
    }
    if (isInCallFn()) {
      deferForActiveCall(
        'timeout-dialog',
        `Session modal "${found.matchedText}" seen during active call - waiting until call ends`,
      );
      return;
    }

    const budget = canAttemptAutoRecovery(config.maxAutoRetriesPerHour, now);
    if (!budget.allowed) {
      logDiag(
        'loop-guard-paused',
        `Paused auto sign-in after ${budget.attemptsLastHour} attempts in the past hour`,
      );
      pendingRecovery = null;
      return;
    }

    cooldownUntil = now + 15_000;
    recordRecoveryAttempt(now);
    pendingRecovery = null;
    stormTimerId = clearTimer(stormTimerId);
    clickTimerId = clearTimer(clickTimerId);
    clickTimerId = window.setTimeout(() => {
      clickTimerId = null;
      const latestConfig = getConfig();
      if (!latestConfig.autoRecoverSession) {
        return;
      }
      if (isInCallFn()) {
        deferForActiveCall(
          'timeout-dialog',
          'Call became active before clicking sign-in - deferring until call ends',
        );
        return;
      }
      const isDisabled =
        (found.button as HTMLButtonElement).disabled === true ||
        found.button.getAttribute('aria-disabled') === 'true';
      if (!found.button.isConnected || isDisabled) {
        return;
      }
      logDiag(
        'auto-click-triggered',
        `Clicked "${found.matchedText}" button on Teams session modal`,
      );
      found.button.click();
    }, 1200);
  };

  const resumePendingAfterCallEnds = (): void => {
    if (!pendingRecovery) {
      return;
    }
    if (isInCallFn()) {
      callEndTimerId = clearTimer(callEndTimerId);
      return;
    }
    if (callEndTimerId !== null) {
      return;
    }
    callEndTimerId = window.setTimeout(() => {
      callEndTimerId = null;
      if (!pendingRecovery) {
        return;
      }
      if (isInCallFn()) {
        return;
      }
      const config = getConfig();
      if (!config.autoRecoverSession) {
        pendingRecovery = null;
        return;
      }
      const found = findTeamsTimeoutAction(document);
      if (found) {
        logDiag('deferred-recovery-resumed', 'Call finished - resuming session modal sign-in');
        executeModalClick(found);
        return;
      }
      if (pendingRecovery.reason === 'auth-storm' && hasSustainedCoreAuthFailure(nowFn())) {
        logDiag('deferred-recovery-resumed', 'Call finished - resuming auth-storm recovery reload');
        triggerStormReload();
        return;
      }
      logDiag('auth-storm-recovered', 'Pending session recovery cleared after call ended');
      pendingRecovery = null;
    }, callEndSettleMs);
  };

  const inspectDom = (): void => {
    const now = nowFn();
    const config = getConfig();
    if (!config.autoRecoverSession && !config.captureDiagnostics) {
      return;
    }

    if (pendingRecovery && !isInCallFn()) {
      resumePendingAfterCallEnds();
    }

    if (now < cooldownUntil) {
      return;
    }

    const found = findTeamsTimeoutAction(document);
    if (!found) {
      return;
    }

    cooldownUntil = now + 15_000;
    logDiag(
      'timeout-dialog-detected',
      `Detected Teams timeout modal with CTA "${found.matchedText}"`,
      sanitizeHtmlSnapshot(found.dialog.outerHTML),
    );

    if (!config.autoRecoverSession) {
      return;
    }

    if (isInCallFn()) {
      deferForActiveCall(
        'timeout-dialog',
        `Session modal "${found.matchedText}" seen during active call - waiting until call ends`,
      );
      return;
    }

    executeModalClick(found);
  };

  const handleAuthFailure = (url: string, status: number): void => {
    const now = nowFn();
    const cls = classifyAuthEndpoint(url);
    if (!cls || cls.category === 'graph' || status !== 401) {
      return;
    }

    pruneFailures(now);
    failureTimestamps.push({ ts: now, category: cls.category, isCore: cls.isCore });
    if (cls.isCore) {
      failingCoreCategories.set(cls.category, now);
    }

    const config = getConfig();
    if (!config.autoRecoverSession || !hasSustainedCoreAuthFailure(now)) {
      return;
    }

    if (isInCallFn()) {
      deferForActiveCall(
        'auth-storm',
        'Auth 401 failure detected during active call - deferring reload until call ends',
      );
      return;
    }

    if (!pendingRecovery) {
      pendingRecovery = { reason: 'auth-storm', detectedAt: now, deferredLogged: false };
      logDiag(
        'auth-storm-detected',
        `Sustained HTTP 401 across Teams auth endpoint(s): ${cls.category}`,
      );
    }

    if (stormTimerId === null) {
      stormTimerId = window.setTimeout(() => {
        stormTimerId = null;
        triggerStormReload();
      }, stormGraceMs);
    }
  };

  const handleAuthSuccess = (url: string): void => {
    const cls = classifyAuthEndpoint(url);
    if (!cls || cls.category === 'graph') {
      return;
    }
    failingCoreCategories.delete(cls.category);
    if (failingCoreCategories.size === 0) {
      failureTimestamps.length = 0;
      stormTimerId = clearTimer(stormTimerId);
      if (pendingRecovery?.reason === 'auth-storm') {
        logDiag('auth-storm-recovered', `Teams recovered auth on ${cls.category}`);
        pendingRecovery = null;
        callEndTimerId = clearTimer(callEndTimerId);
      }
    }
  };

  const handleRealCallChange = (inCall: boolean): void => {
    if (inCall) {
      callEndTimerId = clearTimer(callEndTimerId);
      if (clickTimerId !== null || stormTimerId !== null) {
        const reason: PendingRecovery['reason'] =
          clickTimerId !== null ? 'timeout-dialog' : 'auth-storm';
        deferForActiveCall(
          reason,
          'Active call started - pausing pending session recovery until call ends',
        );
      }
      return;
    }
    if (pendingRecovery) {
      resumePendingAfterCallEnds();
    }
  };

  activeWatchHooks = {
    onAuthFailure: handleAuthFailure,
    onAuthSuccess: handleAuthSuccess,
    onRealCallChange: handleRealCallChange,
  };

  const intervalId = window.setInterval(() => {
    if (pendingRecovery && !isInCallFn()) {
      resumePendingAfterCallEnds();
    }
    inspectDom();
  }, 2000);

  let observer: MutationObserver | null = null;
  const attachObserver = (): void => {
    if (!document.documentElement || observer) {
      return;
    }
    observer = new MutationObserver(() => {
      inspectDom();
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  };

  let domReadyAttached = false;
  if (document.readyState === 'loading') {
    domReadyAttached = true;
    document.addEventListener('DOMContentLoaded', attachObserver, { once: true });
  } else {
    attachObserver();
  }

  return () => {
    window.clearInterval(intervalId);
    clickTimerId = clearTimer(clickTimerId);
    stormTimerId = clearTimer(stormTimerId);
    callEndTimerId = clearTimer(callEndTimerId);
    if (domReadyAttached) {
      document.removeEventListener('DOMContentLoaded', attachObserver);
    }
    observer?.disconnect();
    if (activeWatchHooks?.onAuthFailure === handleAuthFailure) {
      activeWatchHooks = null;
    }
  };
}

function handleEntraLoginAccountPicker(getConfig: () => SessionGuardConfig): () => void {
  const handoffTs = gmGet<number>(SESSION_PENDING_HANDOFF_KEY, 0);
  const referrerUrl = parseHttpUrl(document.referrer);
  const fromTeamsReferrer = referrerUrl !== null && isTeamsOriginHost(referrerUrl.hostname);
  const fromTeamsRedirect = isTeamsAuthRedirectUrl(window.location.href);
  const recentHandoff = Date.now() - handoffTs < HANDOFF_VALIDITY_MS;

  if (!fromTeamsReferrer && !fromTeamsRedirect && !recentHandoff) {
    return () => {};
  }

  let tileHandled = false;
  let kmsiHandled = false;
  let clickTimerId: number | null = null;

  const hasPasswordOrMfaPrompt = (): boolean => {
    const visiblePassword = document.querySelector<HTMLInputElement>(
      'input[type="password"]:not([aria-hidden="true"])',
    );
    if (visiblePassword && isElementVisible(visiblePassword)) {
      return true;
    }
    return Boolean(document.querySelector(MFA_SELECTOR));
  };

  const reserveEntraStep = (): boolean => {
    const now = Date.now();
    const consumedTs = gmGet<number>(SESSION_HANDOFF_CONSUMED_KEY, 0);
    // Avoid double-counting the initial Entra pick belonging to a fresh Teams handoff
    if (recentHandoff && consumedTs !== handoffTs) {
      gmSet(SESSION_HANDOFF_CONSUMED_KEY, handoffTs);
      return true;
    }
    const config = getConfig();
    const budget = canAttemptAutoRecovery(config.maxAutoRetriesPerHour, now);
    if (!budget.allowed) {
      return false;
    }
    recordRecoveryAttempt(now);
    return true;
  };

  const tryPickAccountOrKmsi = (): void => {
    const config = getConfig();
    if (!config.autoRecoverSession) {
      return;
    }

    if (hasPasswordOrMfaPrompt()) {
      return;
    }

    // Handle Entra "Stay signed in?" (KMSI) confirmation after account selection
    if (!kmsiHandled) {
      const kmsiBtn = document.querySelector<HTMLInputElement | HTMLButtonElement>('#idSIButton9');
      const bodyText = document.body?.textContent ?? '';
      const hasKmsiCue =
        Boolean(document.querySelector('#KmsiCheckboxField')) ||
        KMSI_BODY_CUE_PATTERNS.some((re) => re.test(bodyText));
      if (kmsiBtn && hasKmsiCue && isElementVisible(kmsiBtn) && !kmsiBtn.disabled) {
        kmsiHandled = true;
        if (config.captureDiagnostics) {
          recordSessionDiagnostic({
            timestamp: Date.now(),
            host: window.location.hostname,
            event: 'entra-kmsi-confirmed',
            summary: 'Confirmed Entra "Stay signed in?" prompt to resume Teams session',
          });
        }
        clickTimerId = window.setTimeout(() => {
          clickTimerId = null;
          if (!getConfig().autoRecoverSession || hasPasswordOrMfaPrompt() || !kmsiBtn.isConnected) {
            return;
          }
          kmsiBtn.click();
        }, 700);
        return;
      }
    }

    if (tileHandled) {
      return;
    }

    const tiles = Array.from(
      document.querySelectorAll<HTMLElement>(
        '[data-test-id], div.table[role="button"], div.tile-container div.table',
      ),
    ).filter((el) => {
      const idAttr = el.getAttribute('data-test-id') ?? '';
      return idAttr.includes('@') || el.querySelector('small, .table-cell') !== null;
    });

    if (tiles.length === 0) {
      return;
    }

    const hint = config.preferredAccountHint.trim().toLowerCase();
    let targetTile: HTMLElement | null = null;

    if (hint.length > 0) {
      targetTile =
        tiles.find((el) => {
          const text = `${el.getAttribute('data-test-id') ?? ''} ${el.textContent ?? ''}`;
          return text.toLowerCase().includes(hint);
        }) ?? null;
    } else if (tiles.length === 1) {
      targetTile = tiles[0] ?? null;
    }

    if (!targetTile || !reserveEntraStep()) {
      return;
    }

    tileHandled = true;
    if (config.captureDiagnostics) {
      recordSessionDiagnostic({
        timestamp: Date.now(),
        host: window.location.hostname,
        event: 'entra-account-tile',
        summary: 'Selected remembered Entra account tile to resume Teams session',
        sanitizedHtml: sanitizeHtmlSnapshot(targetTile.outerHTML),
      });
    }

    clickTimerId = window.setTimeout(() => {
      clickTimerId = null;
      if (!getConfig().autoRecoverSession || hasPasswordOrMfaPrompt() || !targetTile?.isConnected) {
        return;
      }
      targetTile.click();
    }, 900);
  };

  const timer = window.setInterval(tryPickAccountOrKmsi, 1500);
  return () => {
    window.clearInterval(timer);
    if (clickTimerId !== null) {
      window.clearTimeout(clickTimerId);
      clickTimerId = null;
    }
  };
}

export function startSessionGuard(options: SessionGuardOptions = {}): () => void {
  const store = getPilotStore();
  const getConfig = () => store.getState().sessionGuard;
  const host = window.location.hostname;

  if (host === 'login.microsoftonline.com') {
    return handleEntraLoginAccountPicker(getConfig);
  }
  return handleTeamsSessionWatch(getConfig, options);
}

export function notifyHttpAuthFailure(url: string, status: number): void {
  const store = getPilotStore();
  const { captureDiagnostics } = store.getState().sessionGuard;
  if (captureDiagnostics) {
    recordSessionDiagnostic({
      timestamp: Date.now(),
      host: window.location.hostname,
      event: 'http-401',
      summary: `HTTP ${status} observed on ${redactDiagnosticUrl(url)}`,
    });
  }
  activeWatchHooks?.onAuthFailure(url, status);
}

export function notifyHttpAuthSuccess(url: string): void {
  activeWatchHooks?.onAuthSuccess(url);
}

export function notifyRealCallStateChange(inCall: boolean): void {
  activeWatchHooks?.onRealCallChange(inCall);
}
