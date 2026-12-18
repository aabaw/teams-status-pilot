import { gmGet, gmSet } from '../storage/gmBridge';
import { getPilotStore, recordSessionDiagnostic } from '../storage/store';
import type { SessionGuardConfig } from '../types';

export const SESSION_RETRY_HISTORY_KEY = 'tsp_session_retry_history_v1';
export const SESSION_PENDING_HANDOFF_KEY = 'tsp_session_handoff_ts_v1';

const ONE_HOUR_MS = 3_600_000;
const HANDOFF_VALIDITY_MS = 5 * 60_000;

const TIMEOUT_TEXT_PATTERNS: readonly RegExp[] = [
  /session\s+(has\s+)?expired/i,
  /sign\s+in\s+again/i,
  /we\s+couldn['’]?t\s+sign\s+you\s+in/i,
  /need\s+to\s+sign\s+in/i,
  /authentication\s+(expired|required)/i,
  /refresh\s+your\s+session/i,
];

const SIGN_IN_CTA_PATTERNS: readonly RegExp[] = [
  /^sign\s*in$/i,
  /^sign\s*in\s*again$/i,
  /^reconnect$/i,
  /^refresh$/i,
  /^try\s*again$/i,
  /^continue$/i,
];

export function sanitizeHtmlSnapshot(rawHtml: string, maxLength = 1600): string {
  const redacted = rawHtml
    // Redact Bearer / JWT strings
    .replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[REDACTED_JWT]')
    // Redact email addresses
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]')
    // Redact URL query parameters
    .replace(/(https?:\/\/[^\s"'<>?]+)\?[^\s"'<>]*/g, '$1?[REDACTED_QUERY]')
    // Redact value="..." attributes
    .replace(/\bvalue="[^"]*"/gi, 'value="[REDACTED]"')
    // Collapse excess whitespace
    .replace(/\s+/g, ' ')
    .trim();

  return redacted.length > maxLength ? `${redacted.slice(0, maxLength)}...` : redacted;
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

export function findTeamsTimeoutAction(root: ParentNode): {
  dialog: HTMLElement;
  button: HTMLButtonElement;
  matchedText: string;
} | null {
  const containers = root.querySelectorAll<HTMLElement>(
    [
      '[role="dialog"]',
      '[role="alertdialog"]',
      '[data-tid*="error"]',
      '[data-tid*="auth"]',
      '.fui-DialogSurface',
    ].join(', '),
  );

  for (const dialog of containers) {
    const text = (dialog.textContent ?? '').trim();
    if (text.length === 0 || text.length > 1200) {
      continue;
    }
    const matchedPattern = TIMEOUT_TEXT_PATTERNS.find((regex) => regex.test(text));
    if (!matchedPattern) {
      continue;
    }

    const buttons = dialog.querySelectorAll<HTMLButtonElement>('button');
    for (const btn of buttons) {
      const label = (btn.textContent ?? btn.getAttribute('aria-label') ?? '').trim();
      if (SIGN_IN_CTA_PATTERNS.some((cta) => cta.test(label)) && !btn.disabled) {
        return {
          dialog,
          button: btn,
          matchedText: label,
        };
      }
    }
  }

  return null;
}

function handleTeamsSessionWatch(getConfig: () => SessionGuardConfig): () => void {
  let cooldownUntil = 0;
  let clickTimerId: number | null = null;

  const inspectDom = (): void => {
    const now = Date.now();
    if (now < cooldownUntil) {
      return;
    }

    const config = getConfig();
    if (!config.autoRecoverSession && !config.captureDiagnostics) {
      return;
    }

    const found = findTeamsTimeoutAction(document);
    if (!found) {
      return;
    }

    cooldownUntil = now + 15_000;
    const host = window.location.hostname;

    if (config.captureDiagnostics) {
      recordSessionDiagnostic({
        timestamp: now,
        host,
        event: 'timeout-dialog-detected',
        summary: `Detected Teams timeout modal with CTA "${found.matchedText}"`,
        sanitizedHtml: sanitizeHtmlSnapshot(found.dialog.outerHTML),
      });
    }

    if (!config.autoRecoverSession) {
      return;
    }

    const budget = canAttemptAutoRecovery(config.maxAutoRetriesPerHour, now);
    if (!budget.allowed) {
      if (config.captureDiagnostics) {
        recordSessionDiagnostic({
          timestamp: now,
          host,
          event: 'loop-guard-paused',
          summary: `Paused auto sign-in after ${budget.attemptsLastHour} attempts in the past hour`,
        });
      }
      return;
    }

    recordRecoveryAttempt(now);
    clickTimerId = window.setTimeout(() => {
      clickTimerId = null;
      const latestConfig = getConfig();
      if (!latestConfig.autoRecoverSession || !found.button.isConnected || found.button.disabled) {
        return;
      }
      if (latestConfig.captureDiagnostics) {
        recordSessionDiagnostic({
          timestamp: Date.now(),
          host,
          event: 'auto-click-triggered',
          summary: `Clicked "${found.matchedText}" button on Teams session modal`,
        });
      }
      found.button.click();
    }, 1200);
  };

  const intervalId = window.setInterval(inspectDom, 4000);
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
    if (clickTimerId !== null) {
      window.clearTimeout(clickTimerId);
      clickTimerId = null;
    }
    if (domReadyAttached) {
      document.removeEventListener('DOMContentLoaded', attachObserver);
    }
    observer?.disconnect();
  };
}

function handleEntraLoginAccountPicker(getConfig: () => SessionGuardConfig): () => void {
  const handoffTs = gmGet<number>(SESSION_PENDING_HANDOFF_KEY, 0);
  const fromTeamsReferrer = document.referrer.includes('teams.');
  const recentHandoff = Date.now() - handoffTs < HANDOFF_VALIDITY_MS;

  if (!fromTeamsReferrer && !recentHandoff) {
    return () => {};
  }

  let handled = false;
  let clickTimerId: number | null = null;

  const tryPickAccount = (): void => {
    if (handled) {
      return;
    }
    const config = getConfig();
    if (!config.autoRecoverSession) {
      return;
    }

    // Never click if a visible password input or MFA prompt is present
    const visiblePassword = document.querySelector<HTMLInputElement>(
      'input[type="password"]:not([aria-hidden="true"])',
    );
    if (visiblePassword && visiblePassword.getClientRects().length > 0) {
      const style = window.getComputedStyle(visiblePassword);
      if (style.display !== 'none' && style.visibility !== 'hidden') {
        return;
      }
    }
    if (
      document.querySelector(
        '#idDiv_SAOTCAS_Description, #idTxtBx_SAOTCC_OTC, #idDiv_SAOTCS_Proofs, input[name="otc"]',
      )
    ) {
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

    if (!targetTile) {
      return;
    }

    const budget = canAttemptAutoRecovery(config.maxAutoRetriesPerHour);
    if (!budget.allowed) {
      return;
    }

    handled = true;
    recordRecoveryAttempt();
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
      if (!getConfig().autoRecoverSession || !targetTile?.isConnected) {
        return;
      }
      targetTile.click();
    }, 900);
  };

  const timer = window.setInterval(tryPickAccount, 1500);
  return () => {
    window.clearInterval(timer);
    if (clickTimerId !== null) {
      window.clearTimeout(clickTimerId);
      clickTimerId = null;
    }
  };
}

export function startSessionGuard(): () => void {
  const store = getPilotStore();
  const getConfig = () => store.getState().sessionGuard;
  const host = window.location.hostname;

  if (host === 'login.microsoftonline.com') {
    return handleEntraLoginAccountPicker(getConfig);
  }
  return handleTeamsSessionWatch(getConfig);
}

export function notifyHttpAuthFailure(url: string, status: number): void {
  const store = getPilotStore();
  const { captureDiagnostics } = store.getState().sessionGuard;
  if (!captureDiagnostics) {
    return;
  }

  let cleanPath = url;
  try {
    const parsed = new URL(url);
    cleanPath = `${parsed.origin}${parsed.pathname}`;
  } catch {
    // Keep raw string if relative
  }

  recordSessionDiagnostic({
    timestamp: Date.now(),
    host: window.location.hostname,
    event: 'http-401',
    summary: `HTTP ${status} observed on ${cleanPath}`,
  });
}
