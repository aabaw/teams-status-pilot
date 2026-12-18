import type { DayOfWeek, DaySchedule, ScheduleConfig } from '../types';

export interface ScheduleEvaluation {
  active: boolean;
  inLunch: boolean;
  lunchStatus: 'Away' | 'BeRightBack' | null;
  windowEndsAt: number | null;
}

export function parseTimeToMinutes(hhmm: string, fallbackMinutes: number): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) {
    return fallbackMinutes;
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
    return fallbackMinutes;
  }
  return hours * 60 + minutes;
}

function hashDaySeed(seedInput: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seedInput.length; i++) {
    hash ^= seedInput.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function computeDailyLunchWindowMinutes(
  dateKey: string,
  startTime: string,
  endTime: string,
  jitterMinutes: number,
): { startMinutes: number; endMinutes: number } {
  const baseStart = parseTimeToMinutes(startTime, 12 * 60 + 30);
  const baseEnd = parseTimeToMinutes(endTime, 13 * 60 + 30);
  const safeJitter = Math.max(0, Math.min(30, Math.round(jitterMinutes)));

  if (safeJitter === 0) {
    return { startMinutes: baseStart, endMinutes: baseEnd };
  }

  const startHash = hashDaySeed(`${dateKey}:lunch-start`);
  const endHash = hashDaySeed(`${dateKey}:lunch-end`);
  const span = safeJitter * 2 + 1;

  const startOffset = (startHash % span) - safeJitter;
  const endOffset = (endHash % span) - safeJitter;

  const startMinutes = Math.max(0, Math.min(1439, baseStart + startOffset));
  const endMinutes = Math.max(
    Math.min(1439, startMinutes + 15),
    Math.min(1439, baseEnd + endOffset),
  );

  return { startMinutes, endMinutes };
}

export function formatLocalDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function isWithinDaySchedule(currentMinutes: number, daySchedule: DaySchedule): boolean {
  if (!daySchedule.enabled) {
    return false;
  }
  const start = parseTimeToMinutes(daySchedule.startTime, 9 * 60);
  const end = parseTimeToMinutes(daySchedule.endTime, 18 * 60);

  if (start === end) {
    return false;
  }
  if (start < end) {
    return currentMinutes >= start && currentMinutes < end;
  }
  return currentMinutes >= start || currentMinutes < end;
}

function timestampForTodayMinute(baseDate: Date, targetMinutes: number): number {
  const copy = new Date(baseDate.getTime());
  const hours = Math.floor(targetMinutes / 60);
  const mins = targetMinutes % 60;
  copy.setHours(hours, mins, 0, 0);
  if (copy.getTime() <= baseDate.getTime()) {
    copy.setDate(copy.getDate() + 1);
  }
  return copy.getTime();
}

export function evaluateSchedule(
  schedule: ScheduleConfig,
  nowDate: Date = new Date(),
): ScheduleEvaluation {
  if (schedule.source === 'disabled') {
    return {
      active: true,
      inLunch: false,
      lunchStatus: null,
      windowEndsAt: null,
    };
  }

  const activeDays = schedule.source === 'teams-sync' ? schedule.synced.days : schedule.manualDays;
  const dayIndex = nowDate.getDay() as DayOfWeek;
  const todaySchedule = activeDays[dayIndex];
  const currentMinutes = nowDate.getHours() * 60 + nowDate.getMinutes();

  let withinWork = isWithinDaySchedule(currentMinutes, todaySchedule);
  let activeEndMinutes = parseTimeToMinutes(todaySchedule.endTime, 18 * 60);
  let hasActiveEnd = todaySchedule.enabled;

  // Also check if an overnight shift started yesterday and extends into this morning
  if (!withinWork) {
    const yesterdayIndex = ((dayIndex + 6) % 7) as DayOfWeek;
    const yesterday = activeDays[yesterdayIndex];
    if (yesterday.enabled) {
      const yStart = parseTimeToMinutes(yesterday.startTime, 9 * 60);
      const yEnd = parseTimeToMinutes(yesterday.endTime, 18 * 60);
      if (yStart > yEnd && currentMinutes < yEnd) {
        withinWork = true;
        activeEndMinutes = yEnd;
        hasActiveEnd = true;
      }
    }
  }

  if (!withinWork) {
    return {
      active: false,
      inLunch: false,
      lunchStatus: null,
      windowEndsAt: null,
    };
  }

  if (schedule.lunch.enabled) {
    const dateKey = formatLocalDateKey(nowDate);
    const lunchWindow = computeDailyLunchWindowMinutes(
      dateKey,
      schedule.lunch.startTime,
      schedule.lunch.endTime,
      schedule.lunch.jitterMinutes,
    );

    if (currentMinutes >= lunchWindow.startMinutes && currentMinutes < lunchWindow.endMinutes) {
      return {
        active: true,
        inLunch: true,
        lunchStatus: schedule.lunch.status,
        windowEndsAt: timestampForTodayMinute(nowDate, lunchWindow.endMinutes),
      };
    }
  }

  return {
    active: true,
    inLunch: false,
    lunchStatus: null,
    windowEndsAt: hasActiveEnd ? timestampForTodayMinute(nowDate, activeEndMinutes) : null,
  };
}
