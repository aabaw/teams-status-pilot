import { createDefaultWeekSchedule } from '../storage/defaults';
import type { DayOfWeek, DaySchedule, SyncedWorkHours } from '../types';
import { getCapturedGraphAuth, getNativeFetch } from './interceptor';

const DAY_NAME_MAP: Record<string, DayOfWeek> = {
  sunday: 0,
  sun: 0,
  monday: 1,
  mon: 1,
  tuesday: 2,
  tue: 2,
  wednesday: 3,
  wed: 3,
  thursday: 4,
  thu: 4,
  friday: 5,
  fri: 5,
  saturday: 6,
  sat: 6,
};

export function normalizeTimeString(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') {
    return fallback;
  }
  const match = /^(\d{1,2}):(\d{2})/.exec(raw.trim());
  if (!match) {
    return fallback;
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
    return fallback;
  }
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

function buildDisabledWeek(startTime = '09:00', endTime = '18:00'): Record<DayOfWeek, DaySchedule> {
  const base = createDefaultWeekSchedule();
  for (const key of [0, 1, 2, 3, 4, 5, 6] as const) {
    base[key] = {
      enabled: false,
      startTime,
      endTime,
    };
  }
  return base;
}

export function parseWorkHoursPayload(
  payload: unknown,
  sourceEndpoint = 'teams-passive',
  now = Date.now(),
): SyncedWorkHours | null {
  if (!payload || typeof payload !== 'object') {
    return null;
  }
  const root = payload as Record<string, unknown>;

  // Format 1: Microsoft Graph /v1.0/me/mailboxSettings (or direct workingHours object)
  const workingHours =
    root.workingHours && typeof root.workingHours === 'object'
      ? (root.workingHours as Record<string, unknown>)
      : Array.isArray(root.daysOfWeek)
        ? root
        : null;

  if (workingHours && Array.isArray(workingHours.daysOfWeek)) {
    const startTime = normalizeTimeString(workingHours.startTime, '09:00');
    const endTime = normalizeTimeString(workingHours.endTime, '18:00');
    const days = buildDisabledWeek(startTime, endTime);

    let matchedDays = 0;
    for (const entry of workingHours.daysOfWeek) {
      if (typeof entry !== 'string') {
        continue;
      }
      const dayIndex = DAY_NAME_MAP[entry.toLowerCase()];
      if (dayIndex !== undefined) {
        days[dayIndex] = {
          enabled: true,
          startTime,
          endTime,
        };
        matchedDays += 1;
      }
    }

    if (matchedDays > 0 || workingHours.daysOfWeek.length === 0) {
      const tzObj = workingHours.timeZone as Record<string, unknown> | string | undefined;
      const timeZone =
        typeof tzObj === 'string' ? tzObj : typeof tzObj?.name === 'string' ? tzObj.name : null;

      return {
        lastSyncedAt: now,
        timeZone,
        sourceEndpoint,
        days,
      };
    }
  }

  // Format 2: Microsoft Graph /me/settings/workHoursAndLocations recurrences / workPlan
  const recurrences = extractRecurrenceList(root);
  if (recurrences && recurrences.length > 0) {
    const days = buildDisabledWeek();
    let timeZone: string | null = null;
    let matched = 0;

    for (const item of recurrences) {
      if (!item || typeof item !== 'object') {
        continue;
      }
      const rec = item as Record<string, unknown>;
      const rawDay =
        typeof rec.dayOfWeek === 'string'
          ? rec.dayOfWeek
          : typeof rec.day === 'string'
            ? rec.day
            : null;
      if (!rawDay) {
        continue;
      }
      const dayIndex = DAY_NAME_MAP[rawDay.toLowerCase()];
      if (dayIndex === undefined) {
        continue;
      }

      const range =
        rec.timeRange && typeof rec.timeRange === 'object'
          ? (rec.timeRange as Record<string, unknown>)
          : rec;

      const startTime = normalizeTimeString(range.startTime ?? range.start, '09:00');
      const endTime = normalizeTimeString(range.endTime ?? range.end, '18:00');
      days[dayIndex] = {
        enabled: rec.enabled !== false,
        startTime,
        endTime,
      };
      if (!timeZone && typeof rec.timeZone === 'string') {
        timeZone = rec.timeZone;
      }
      matched += 1;
    }

    if (matched > 0) {
      return {
        lastSyncedAt: now,
        timeZone,
        sourceEndpoint,
        days,
      };
    }
  }

  return null;
}

function extractRecurrenceList(root: Record<string, unknown>): unknown[] | null {
  if (Array.isArray(root.recurrences)) {
    return root.recurrences;
  }
  if (Array.isArray(root.workHours)) {
    return root.workHours;
  }
  if (root.workPlan && typeof root.workPlan === 'object') {
    const plan = root.workPlan as Record<string, unknown>;
    if (Array.isArray(plan.recurrences)) {
      return plan.recurrences;
    }
  }
  if (Array.isArray(root.value)) {
    return root.value;
  }
  return null;
}

export async function fetchWorkHoursFromGraph(): Promise<{
  synced: SyncedWorkHours | null;
  error: string | null;
}> {
  const auth = getCapturedGraphAuth();
  if (!auth) {
    return {
      synced: null,
      error: 'No Graph token captured yet - open the Teams Calendar tab once to trigger sync.',
    };
  }

  const fetchFn = getNativeFetch();
  const endpoints = [
    'https://graph.microsoft.com/v1.0/me/settings/workHoursAndLocations',
    'https://graph.microsoft.com/v1.0/me/mailboxSettings/workingHours',
    'https://graph.microsoft.com/v1.0/me/mailboxSettings',
  ];

  for (const endpoint of endpoints) {
    try {
      const response = await fetchFn(endpoint, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${auth.token}`,
          Accept: 'application/json',
        },
      });
      if (!response.ok) {
        continue;
      }
      const data: unknown = await response.json();
      const parsed = parseWorkHoursPayload(data, endpoint);
      if (parsed) {
        return {
          synced: parsed,
          error: null,
        };
      }
    } catch {
      // Fall through to next candidate Graph endpoint
    }
  }

  return {
    synced: null,
    error: 'Graph token lacks mailbox/work-hours scope; passive sync remains active.',
  };
}
