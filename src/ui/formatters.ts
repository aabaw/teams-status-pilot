import {
  type CornerAnchor,
  type PillPosition,
  type PilotState,
  PRESENCE_META,
  type RuntimeTelemetry,
} from '../types';

export interface PillSummary {
  primary: string;
  secondary: string;
  badgeStatus: PilotState['fixedStatus'] | null;
}

export interface KeyLikeEvent {
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  key: string;
  code?: string;
}

export function formatCountdown(remainingMs: number): string {
  const clampedSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const hours = Math.floor(clampedSeconds / 3600);
  const minutes = Math.floor((clampedSeconds % 3600) / 60);
  const seconds = clampedSeconds % 60;

  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');

  if (hours > 0) {
    return `${hours}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

export function formatSyncTimestamp(timestamp: number | null): string {
  if (!timestamp || !Number.isFinite(timestamp)) {
    return 'Not synced yet';
  }
  const date = new Date(timestamp);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `Synced ${month}/${day} ${hh}:${mm}`;
}

export function buildPillSummary(
  state: PilotState,
  telemetry: RuntimeTelemetry,
  now = Date.now(),
): PillSummary {
  if (!state.pilotEnabled) {
    return {
      primary: 'Pilot Off',
      secondary: 'Native',
      badgeStatus: null,
    };
  }

  if (state.mode === 'timed' && state.timedOverride.active) {
    const meta = PRESENCE_META[state.timedOverride.status];
    const remaining = Math.max(0, state.timedOverride.expiresAt - now);
    return {
      primary: meta.shortLabel,
      secondary: formatCountdown(remaining),
      badgeStatus: state.timedOverride.status,
    };
  }

  if (telemetry.scheduleDormant) {
    if (telemetry.effectiveStatus) {
      const meta = PRESENCE_META[telemetry.effectiveStatus];
      return {
        primary: meta.shortLabel,
        secondary: 'Off-hours',
        badgeStatus: telemetry.effectiveStatus,
      };
    }
    return {
      primary: 'Dormant',
      secondary: 'Off-hours',
      badgeStatus: null,
    };
  }

  if (telemetry.inLunchWindow && telemetry.effectiveStatus) {
    const meta = PRESENCE_META[telemetry.effectiveStatus];
    return {
      primary: 'Lunch',
      secondary: meta.shortLabel,
      badgeStatus: telemetry.effectiveStatus,
    };
  }

  if (telemetry.inCalendarMeeting) {
    return {
      primary: 'In Meeting',
      secondary: 'Yielded',
      badgeStatus: 'Busy',
    };
  }

  if (state.mode === 'off') {
    const hasSchedule = state.schedule.source !== 'disabled' || state.schedule.lunch.enabled;
    return {
      primary: 'Native',
      secondary: hasSchedule ? 'Scheduled' : 'Teams',
      badgeStatus: null,
    };
  }

  if (state.mode === 'fixed') {
    const meta = PRESENCE_META[state.fixedStatus];
    return {
      primary: meta.shortLabel,
      secondary: 'Fixed',
      badgeStatus: state.fixedStatus,
    };
  }

  if (telemetry.inActiveCall && state.simulation.pauseDuringCalls) {
    return {
      primary: 'In Call',
      secondary: 'Sim paused',
      badgeStatus: 'Busy',
    };
  }

  const activeStatus = telemetry.effectiveStatus ?? 'Available';
  const meta = PRESENCE_META[activeStatus];
  return {
    primary: meta.shortLabel,
    secondary: `Sim ${state.simulation.availablePercent}%`,
    badgeStatus: activeStatus,
  };
}

export function normalizeShortcutString(raw: string): string {
  const tokens = raw
    .split('+')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (tokens.length === 0) {
    return 'Alt+Shift+P';
  }

  let ctrl = false;
  let alt = false;
  let shift = false;
  let meta = false;
  let mainKey = '';

  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (lower === 'ctrl' || lower === 'control') {
      ctrl = true;
    } else if (lower === 'alt' || lower === 'option') {
      alt = true;
    } else if (lower === 'shift') {
      shift = true;
    } else if (lower === 'meta' || lower === 'cmd' || lower === 'win') {
      meta = true;
    } else {
      mainKey = token.length === 1 ? token.toUpperCase() : token;
    }
  }

  if (!mainKey) {
    mainKey = 'P';
  }
  if (!ctrl && !alt && !meta) {
    alt = true;
    shift = true;
  }

  const parts: string[] = [];
  if (ctrl) parts.push('Ctrl');
  if (alt) parts.push('Alt');
  if (shift) parts.push('Shift');
  if (meta) parts.push('Meta');
  parts.push(mainKey);
  return parts.join('+');
}

export function matchesShortcut(event: KeyLikeEvent, shortcut: string): boolean {
  const normalized = normalizeShortcutString(shortcut);
  const parts = normalized.split('+');
  const expectedKey = (parts[parts.length - 1] ?? '').toLowerCase();
  if (!expectedKey) {
    return false;
  }

  const expectCtrl = parts.includes('Ctrl');
  const expectAlt = parts.includes('Alt');
  const expectShift = parts.includes('Shift');
  const expectMeta = parts.includes('Meta');

  if (
    event.ctrlKey !== expectCtrl ||
    event.altKey !== expectAlt ||
    event.shiftKey !== expectShift ||
    event.metaKey !== expectMeta
  ) {
    return false;
  }

  if (event.key.toLowerCase() === expectedKey) {
    return true;
  }
  if (event.code) {
    const codeKey = event.code
      .replace(/^Digit/, '')
      .replace(/^Key/, '')
      .toLowerCase();
    return codeKey === expectedKey;
  }
  return false;
}

export function computeSnappedPillPosition(params: {
  rectLeft: number;
  rectTop: number;
  rectWidth: number;
  rectHeight: number;
  viewportWidth: number;
  viewportHeight: number;
}): PillPosition {
  const centerX = params.rectLeft + params.rectWidth / 2;
  const centerY = params.rectTop + params.rectHeight / 2;

  const isRight = centerX >= params.viewportWidth / 2;
  const isBottom = centerY >= params.viewportHeight / 2;

  let corner: CornerAnchor = 'bottom-right';
  if (isBottom && !isRight) {
    corner = 'bottom-left';
  } else if (!isBottom && isRight) {
    corner = 'top-right';
  } else if (!isBottom && !isRight) {
    corner = 'top-left';
  }

  const rawX = isRight
    ? params.viewportWidth - (params.rectLeft + params.rectWidth)
    : params.rectLeft;
  const rawY = isBottom
    ? params.viewportHeight - (params.rectTop + params.rectHeight)
    : params.rectTop;

  const maxOffsetX = Math.max(12, Math.floor(params.viewportWidth / 2 - params.rectWidth / 2));
  const maxOffsetY = Math.max(12, Math.floor(params.viewportHeight / 2 - params.rectHeight / 2));

  const offsetX = Math.min(maxOffsetX, Math.max(12, Math.round(rawX)));
  const offsetY = Math.min(maxOffsetY, Math.max(12, Math.round(rawY)));

  return {
    corner,
    offsetX,
    offsetY,
  };
}

export interface OutsidePointerLikeEvent {
  isTrusted: boolean;
  target: unknown;
  composedPath?: () => readonly unknown[];
}

function matchesHostNode(candidate: unknown, hostElement: unknown, hostId: string): boolean {
  if (!candidate) {
    return false;
  }
  if (hostElement && candidate === hostElement) {
    return true;
  }
  if (typeof candidate === 'object' && 'id' in candidate) {
    return (candidate as { id?: unknown }).id === hostId;
  }
  return false;
}

export function shouldMinimizeOnOutsidePointerDown(params: {
  event: OutsidePointerLikeEvent;
  hostElement: unknown;
  hostId?: string;
  minimized: boolean;
  hidden: boolean;
}): boolean {
  if (params.minimized || params.hidden || !params.hostElement) {
    return false;
  }
  if (!params.event.isTrusted) {
    return false;
  }
  const hostId = params.hostId ?? 'tsp-shadow-host';
  if (typeof params.event.composedPath === 'function') {
    for (const entry of params.event.composedPath()) {
      if (matchesHostNode(entry, params.hostElement, hostId)) {
        return false;
      }
    }
  }
  if (matchesHostNode(params.event.target, params.hostElement, hostId)) {
    return false;
  }
  return true;
}
