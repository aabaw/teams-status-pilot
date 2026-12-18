import type { CalendarBusyState, CalendarEventWindow, CalendarYieldConfig } from '../types';
import { getCapturedGraphAuth, getNativeFetch, invalidateCapturedGraphAuth } from './interceptor';

const BUSY_STATE_MAP: Record<string, CalendarBusyState> = {
  free: 'free',
  tentative: 'tentative',
  busy: 'busy',
  oof: 'oof',
  outofoffice: 'oof',
  workingelsewhere: 'workingElsewhere',
};

function parseDateMs(raw: unknown, tzHint?: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw;
  }
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return null;
  }
  let text = raw.trim();
  const isUtcHint = typeof tzHint === 'string' && tzHint.trim().toUpperCase() === 'UTC';
  if (isUtcHint && !/(?:Z|[+-]\d{2}:\d{2})$/i.test(text)) {
    text = `${text}Z`;
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeBusyState(raw: unknown): CalendarBusyState {
  if (typeof raw !== 'string') {
    return 'busy';
  }
  const key = raw
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
  return BUSY_STATE_MAP[key] ?? 'busy';
}

export function parseCalendarEventsPayload(payload: unknown): CalendarEventWindow[] {
  if (!payload || typeof payload !== 'object') {
    return [];
  }
  const root = payload as Record<string, unknown>;
  const rawList = Array.isArray(root.value)
    ? root.value
    : Array.isArray(root.events)
      ? root.events
      : Array.isArray(root.eventItems)
        ? root.eventItems
        : Array.isArray(payload)
          ? payload
          : null;

  if (!rawList) {
    return [];
  }

  const results: CalendarEventWindow[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const rec = item as Record<string, unknown>;
    const startObj =
      rec.start && typeof rec.start === 'object' ? (rec.start as Record<string, unknown>) : null;
    const endObj =
      rec.end && typeof rec.end === 'object' ? (rec.end as Record<string, unknown>) : null;

    const startMs = parseDateMs(
      startObj?.dateTime ?? rec.startTime ?? rec.start,
      startObj?.timeZone ?? rec.timeZone,
    );
    const endMs = parseDateMs(
      endObj?.dateTime ?? rec.endTime ?? rec.end,
      endObj?.timeZone ?? rec.timeZone,
    );
    if (startMs === null || endMs === null || endMs <= startMs) {
      continue;
    }

    const id =
      typeof rec.id === 'string' && rec.id.length > 0
        ? rec.id
        : `${startMs}:${endMs}:${String(rec.subject ?? '')}`;
    const subject = typeof rec.subject === 'string' ? rec.subject.trim() : 'Calendar event';
    const showAs = normalizeBusyState(rec.showAs ?? rec.freeBusyStatus ?? rec.busyStatus);
    const isCancelled = rec.isCancelled === true || rec.isCanceled === true;
    const isAllDay = rec.isAllDay === true;

    results.push({
      id,
      subject,
      startMs,
      endMs,
      showAs,
      isAllDay,
      isCancelled,
    });
  }

  return results;
}

export function findActiveBlockingMeeting(
  events: readonly CalendarEventWindow[],
  config: CalendarYieldConfig,
  nowMs = Date.now(),
): CalendarEventWindow | null {
  if (!config.autoYieldInMeetings) {
    return null;
  }

  let bestMatch: CalendarEventWindow | null = null;
  for (const ev of events) {
    if (ev.isCancelled || nowMs < ev.startMs || nowMs >= ev.endMs) {
      continue;
    }
    if (ev.isAllDay && !config.includeAllDayBusy) {
      continue;
    }
    const blocks =
      ev.showAs === 'busy' ||
      ev.showAs === 'oof' ||
      (config.includeTentative && ev.showAs === 'tentative');
    if (!blocks) {
      continue;
    }
    if (!bestMatch || ev.endMs > bestMatch.endMs) {
      bestMatch = ev;
    }
  }
  return bestMatch;
}

export async function fetchCalendarViewFromGraph(
  nowMs = Date.now(),
  lookaheadHours = 12,
): Promise<{ events: CalendarEventWindow[]; error: string | null }> {
  const auth = getCapturedGraphAuth();
  if (!auth) {
    return {
      events: [],
      error: 'No Graph token captured yet - open the Teams Calendar tab once to enable sync.',
    };
  }

  const startIso = new Date(nowMs - 30 * 60_000).toISOString();
  const endIso = new Date(nowMs + lookaheadHours * 3_600_000).toISOString();
  const url =
    'https://graph.microsoft.com/v1.0/me/calendarView' +
    `?startDateTime=${encodeURIComponent(startIso)}` +
    `&endDateTime=${encodeURIComponent(endIso)}` +
    '&$select=id,subject,start,end,showAs,isAllDay,isCancelled&$top=50';

  try {
    const fetchFn = getNativeFetch();
    const response = await fetchFn(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${auth.token}`,
        Accept: 'application/json',
        Prefer: 'outlook.timezone="UTC"',
      },
    });
    if (!response.ok) {
      if (response.status === 401) {
        invalidateCapturedGraphAuth();
      }
      return {
        events: [],
        error: `Graph calendarView returned HTTP ${response.status}`,
      };
    }
    const data: unknown = await response.json();
    return {
      events: parseCalendarEventsPayload(data),
      error: null,
    };
  } catch (err) {
    return {
      events: [],
      error: err instanceof Error ? err.message : 'Network error reading Graph calendarView',
    };
  }
}
