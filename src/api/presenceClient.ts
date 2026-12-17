import type { PresenceStatus } from '../types';
import type { CapturedPresenceAuth } from './interceptor';
import { getCapturedPresenceAuth, getNativeFetch } from './interceptor';

export interface PresenceApiResult {
  ok: boolean;
  httpStatus: number;
  error: string | null;
}

const AVAILABILITY_TO_ACTIVITY: Record<PresenceStatus, string> = {
  Available: 'Available',
  Busy: 'Busy',
  DoNotDisturb: 'DoNotDisturb',
  BeRightBack: 'BeRightBack',
  Away: 'Away',
  Offline: 'OffWork',
};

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

export async function pushForcedAvailability(status: PresenceStatus): Promise<PresenceApiResult> {
  const auth = getCapturedPresenceAuth();
  if (!auth) {
    return {
      ok: false,
      httpStatus: 0,
      error: 'Waiting for Teams presence token - interact with Teams once if just loaded.',
    };
  }

  const fetchFn = getNativeFetch();
  const baseUrl = auth.baseUrl.replace(/\/+$/, '');

  try {
    const response = await fetchFn(`${baseUrl}/v1/me/forceavailability/`, {
      method: 'PUT',
      headers: buildHeaders(auth),
      body: JSON.stringify({
        availability: status,
        activity: AVAILABILITY_TO_ACTIVITY[status],
      }),
    });

    if (!response.ok) {
      return {
        ok: false,
        httpStatus: response.status,
        error: `Presence endpoint returned HTTP ${response.status}`,
      };
    }

    if (status === 'Available' && auth.endpointId) {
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

export async function publishPresenceNote(
  message: string,
  expiresAtTimestamp: number | null = null,
): Promise<PresenceApiResult> {
  const auth = getCapturedPresenceAuth();
  if (!auth) {
    return {
      ok: false,
      httpStatus: 0,
      error: 'Waiting for Teams presence token.',
    };
  }

  const fetchFn = getNativeFetch();
  const baseUrl = auth.baseUrl.replace(/\/+$/, '');
  const trimmed = message.trim();

  const payload: { message: string; expiry?: string } = {
    message: trimmed,
  };

  if (trimmed.length > 0 && expiresAtTimestamp !== null && Number.isFinite(expiresAtTimestamp)) {
    payload.expiry = new Date(expiresAtTimestamp).toISOString();
  }

  try {
    const response = await fetchFn(`${baseUrl}/v1/me/publishnote`, {
      method: 'PUT',
      headers: buildHeaders(auth),
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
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
