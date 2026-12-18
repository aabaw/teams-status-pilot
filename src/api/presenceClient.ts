import type { PresenceStatus } from '../types';
import {
  type CapturedPresenceAuth,
  getCapturedPresenceAuth,
  getNativeFetch,
  hasConfirmedUpsBaseUrl,
  invalidateCapturedPresenceAuth,
  setDiscoveredUpsBaseUrl,
  tryCaptureTokenFromBrowserStorage,
} from './interceptor';

export interface PresenceApiResult {
  ok: boolean;
  httpStatus: number;
  error: string | null;
}

const REGIONAL_UPS_FALLBACKS = ['emea', 'amer', 'apac'] as const;
const ACTIVE_ENDPOINT_STATUSES: ReadonlySet<PresenceStatus> = new Set([
  'Available',
  'Busy',
  'DoNotDisturb',
  'BeRightBack',
]);
const PINNED_NOTE_TAG = '<pinnednote></pinnednote>';

function buildHeaders(auth: CapturedPresenceAuth): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${auth.token}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
    behavioroverride: 'redirectAs404',
    'x-ms-client-type': 'cdlworker',
    'x-ms-client-user-agent': 'Teams-V2-Web',
    'x-ms-client-caller': 'TeamsClient:setPresenceAvailability',
  };

  if (auth.endpointId) {
    headers['x-ms-endpoint-id'] = auth.endpointId;
  }
  if (auth.sessionId) {
    headers['x-ms-session-id'] = auth.sessionId;
  }
  if (auth.clientVersion) {
    headers['x-ms-client-version'] = auth.clientVersion;
  }

  return headers;
}

export function buildAvailabilityPayload(status: PresenceStatus): Record<string, string> {
  if (status === 'Offline') {
    return {
      availability: 'Offline',
      activity: 'OffWork',
    };
  }
  return {
    availability: status,
  };
}

export function formatNoteMessage(rawMessage: string, pinWhenMessaged = false): string {
  const trimmed = rawMessage.trim();
  if (trimmed.length === 0) {
    return '';
  }
  if (!pinWhenMessaged || /<\s*pinnednote\b/i.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed}${PINNED_NOTE_TAG}`;
}

function refreshTokenAfterAuthError(previousToken: string): CapturedPresenceAuth | null {
  invalidateCapturedPresenceAuth();
  const refreshed = tryCaptureTokenFromBrowserStorage();
  if (!refreshed || refreshed.token === previousToken) {
    return null;
  }
  return refreshed;
}

async function probeAlternateUpsRegions(
  fetchFn: typeof fetch,
  auth: CapturedPresenceAuth,
  pathSuffix: string,
  init: RequestInit,
): Promise<Response | null> {
  if (hasConfirmedUpsBaseUrl()) {
    return null;
  }
  const match = /^(https?:\/\/[^/]+)\/ups\/([a-z0-9-]+)/i.exec(auth.baseUrl);
  const origin = match?.[1];
  const regionPart = match?.[2];
  if (!origin || !regionPart) {
    return null;
  }
  const currentRegion = regionPart.toLowerCase();

  for (const region of REGIONAL_UPS_FALLBACKS) {
    if (region === currentRegion) {
      continue;
    }
    const candidateBase = `${origin}/ups/${region}`;
    try {
      const res = await fetchFn(`${candidateBase}${pathSuffix}`, init);
      if (res.ok) {
        setDiscoveredUpsBaseUrl(candidateBase);
        return res;
      }
    } catch {
      // Continue trying remaining regional UPS endpoints
    }
  }
  return null;
}

export async function pushForcedAvailability(status: PresenceStatus): Promise<PresenceApiResult> {
  let auth = getCapturedPresenceAuth() ?? tryCaptureTokenFromBrowserStorage();
  if (!auth) {
    return {
      ok: false,
      httpStatus: 0,
      error: 'Waiting for Teams presence token - interact with Teams once if just loaded.',
    };
  }

  const fetchFn = getNativeFetch();
  const body = JSON.stringify(buildAvailabilityPayload(status));

  try {
    let baseUrl = auth.baseUrl.replace(/\/+$/, '');
    let response = await fetchFn(`${baseUrl}/v1/me/forceavailability/`, {
      method: 'PUT',
      headers: buildHeaders(auth),
      body,
    });

    if ((response.status === 401 || response.status === 403) && auth.source !== 'fetch') {
      const refreshed = refreshTokenAfterAuthError(auth.token);
      if (refreshed) {
        auth = refreshed;
        baseUrl = auth.baseUrl.replace(/\/+$/, '');
        response = await fetchFn(`${baseUrl}/v1/me/forceavailability/`, {
          method: 'PUT',
          headers: buildHeaders(auth),
          body,
        });
      }
    } else if (response.status === 404) {
      const probed = await probeAlternateUpsRegions(fetchFn, auth, '/v1/me/forceavailability/', {
        method: 'PUT',
        headers: buildHeaders(auth),
        body,
      });
      if (probed) {
        response = probed;
        baseUrl = (getCapturedPresenceAuth()?.baseUrl ?? baseUrl).replace(/\/+$/, '');
      }
    }

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        invalidateCapturedPresenceAuth();
      }
      return {
        ok: false,
        httpStatus: response.status,
        error: `Presence endpoint returned HTTP ${response.status} (${auth.source})`,
      };
    }

    if (ACTIVE_ENDPOINT_STATUSES.has(status) && auth.endpointId) {
      await fetchFn(`${baseUrl}/v1/me/reportmyactivity/`, {
        method: 'POST',
        headers: buildHeaders(auth),
        body: JSON.stringify({
          endpointId: auth.endpointId,
          isActive: true,
        }),
      }).catch(() => {
        // Activity heartbeat is supplementary to forceavailability
      });
    }

    return {
      ok: true,
      httpStatus: response.status,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      httpStatus: 0,
      error: err instanceof Error ? err.message : 'Network error calling Teams presence API',
    };
  }
}

export async function resetForcedAvailability(): Promise<PresenceApiResult> {
  let auth = getCapturedPresenceAuth() ?? tryCaptureTokenFromBrowserStorage();
  if (!auth) {
    return {
      ok: false,
      httpStatus: 0,
      error: 'Waiting for Teams presence token.',
    };
  }

  const fetchFn = getNativeFetch();

  try {
    let baseUrl = auth.baseUrl.replace(/\/+$/, '');
    let response = await fetchFn(`${baseUrl}/v1/me/forceavailability/`, {
      method: 'PUT',
      headers: buildHeaders(auth),
      body: '',
    });

    if ((response.status === 401 || response.status === 403) && auth.source !== 'fetch') {
      const refreshed = refreshTokenAfterAuthError(auth.token);
      if (refreshed) {
        auth = refreshed;
        baseUrl = auth.baseUrl.replace(/\/+$/, '');
        response = await fetchFn(`${baseUrl}/v1/me/forceavailability/`, {
          method: 'PUT',
          headers: buildHeaders(auth),
          body: '',
        });
      }
    } else if (response.status === 404) {
      const probed = await probeAlternateUpsRegions(fetchFn, auth, '/v1/me/forceavailability/', {
        method: 'PUT',
        headers: buildHeaders(auth),
        body: '',
      });
      if (probed) {
        response = probed;
        baseUrl = (getCapturedPresenceAuth()?.baseUrl ?? baseUrl).replace(/\/+$/, '');
      }
    }

    if (response.status === 400 || response.status === 411 || response.status === 415) {
      response = await fetchFn(`${baseUrl}/v1/me/forceavailability/`, {
        method: 'PUT',
        headers: buildHeaders(auth),
        body: '{}',
      });
    }

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        invalidateCapturedPresenceAuth();
      }
      return {
        ok: false,
        httpStatus: response.status,
        error: `Reset presence failed with HTTP ${response.status}`,
      };
    }

    const tabVisible = typeof document !== 'undefined' && document.visibilityState === 'visible';
    if (tabVisible && auth.endpointId) {
      await fetchFn(`${baseUrl}/v1/me/reportmyactivity/`, {
        method: 'POST',
        headers: buildHeaders(auth),
        body: JSON.stringify({
          endpointId: auth.endpointId,
          isActive: true,
        }),
      }).catch(() => {
        // Supplementary activity ping after releasing forced override
      });
    }

    return {
      ok: true,
      httpStatus: response.status,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      httpStatus: 0,
      error: err instanceof Error ? err.message : 'Network error resetting Teams presence',
    };
  }
}

export async function publishPresenceNote(
  message: string,
  expiresAtTimestamp: number | null = null,
  pinWhenMessaged = false,
): Promise<PresenceApiResult> {
  let auth = getCapturedPresenceAuth() ?? tryCaptureTokenFromBrowserStorage();
  if (!auth) {
    return {
      ok: false,
      httpStatus: 0,
      error: 'Waiting for Teams presence token.',
    };
  }

  const fetchFn = getNativeFetch();
  const formatted = formatNoteMessage(message, pinWhenMessaged);

  const payload: { message: string; expiry?: string } = {
    message: formatted,
  };

  if (formatted.length > 0 && expiresAtTimestamp !== null && Number.isFinite(expiresAtTimestamp)) {
    payload.expiry = new Date(expiresAtTimestamp).toISOString();
  }

  try {
    let baseUrl = auth.baseUrl.replace(/\/+$/, '');
    let response = await fetchFn(`${baseUrl}/v1/me/publishnote`, {
      method: 'PUT',
      headers: buildHeaders(auth),
      body: JSON.stringify(payload),
    });

    if ((response.status === 401 || response.status === 403) && auth.source !== 'fetch') {
      const refreshed = refreshTokenAfterAuthError(auth.token);
      if (refreshed) {
        auth = refreshed;
        baseUrl = auth.baseUrl.replace(/\/+$/, '');
        response = await fetchFn(`${baseUrl}/v1/me/publishnote`, {
          method: 'PUT',
          headers: buildHeaders(auth),
          body: JSON.stringify(payload),
        });
      }
    }

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        invalidateCapturedPresenceAuth();
      }
      return {
        ok: false,
        httpStatus: response.status,
        error: `Publish note failed with HTTP ${response.status}`,
      };
    }

    return {
      ok: true,
      httpStatus: response.status,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      httpStatus: 0,
      error: err instanceof Error ? err.message : 'Network error publishing status note',
    };
  }
}
