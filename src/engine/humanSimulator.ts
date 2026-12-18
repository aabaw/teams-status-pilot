import type { SimulationBucketState, SimulationConfig, SimulationMeterSnapshot } from '../types';

export type SimulatedStatus = 'Available' | 'Away';

export interface SimulationSnapshot {
  status: SimulatedStatus;
  phaseStartedAt: number;
  nextTransitionAt: number;
  rollingAvailableRatio: number;
}

interface HistorySegment {
  status: SimulatedStatus;
  start: number;
  end: number;
}

const ROLLING_WINDOW_MS = 60 * 60_000;
const MINUTE_MS = 60_000;

export type RandomSource = () => number;

export class HumanSimulator {
  private currentStatus: SimulatedStatus = 'Available';
  private phaseStartedAt = 0;
  private nextTransitionAt = 0;
  private lastConfigSignature = '';
  private readonly history: HistorySegment[] = [];
  private readonly random: RandomSource;

  constructor(random: RandomSource = Math.random) {
    this.random = random;
  }

  reset(): void {
    this.currentStatus = 'Available';
    this.phaseStartedAt = 0;
    this.nextTransitionAt = 0;
    this.lastConfigSignature = '';
    this.history.length = 0;
  }

  evaluate(now: number, config: SimulationConfig): SimulationSnapshot {
    const signature = [
      config.availablePercent,
      config.minBreakMinutes,
      config.maxBreakMinutes,
    ].join(':');

    if (this.nextTransitionAt === 0) {
      this.lastConfigSignature = signature;
      this.startPhase('Available', now, config);
    } else if (signature !== this.lastConfigSignature) {
      this.recordHistorySegment(this.currentStatus, this.phaseStartedAt, now);
      this.lastConfigSignature = signature;
      this.startPhase(this.currentStatus, now, config);
    } else if (now >= this.nextTransitionAt) {
      this.recordHistorySegment(this.currentStatus, this.phaseStartedAt, this.nextTransitionAt);
      const nextStatus: SimulatedStatus = this.currentStatus === 'Available' ? 'Away' : 'Available';
      const transitionBase =
        now - this.nextTransitionAt > ROLLING_WINDOW_MS ? now : this.nextTransitionAt;
      this.startPhase(nextStatus, transitionBase, config);

      if (now >= this.nextTransitionAt) {
        this.startPhase(nextStatus, now, config);
      }
    }

    this.pruneHistory(now);

    return {
      status: this.currentStatus,
      phaseStartedAt: this.phaseStartedAt,
      nextTransitionAt: this.nextTransitionAt,
      rollingAvailableRatio: this.computeRollingRatio(now, config.availablePercent / 100),
    };
  }

  notifyUserActivity(now: number, config: SimulationConfig): boolean {
    if (!config.smartInputYield || this.nextTransitionAt === 0) {
      return false;
    }
    if (this.currentStatus !== 'Away') {
      return false;
    }
    this.recordHistorySegment('Away', this.phaseStartedAt, now);
    this.startPhase('Available', now, config);
    this.pruneHistory(now);
    return true;
  }

  private startPhase(status: SimulatedStatus, startAt: number, config: SimulationConfig): void {
    this.currentStatus = status;
    this.phaseStartedAt = startAt;
    const durationMs =
      status === 'Available'
        ? this.pickAvailableDurationMs(startAt, config)
        : this.pickAwayDurationMs(startAt, config);
    this.nextTransitionAt = startAt + durationMs;
  }

  private pickAwayDurationMs(now: number, config: SimulationConfig): number {
    const targetAvail = Math.min(0.95, Math.max(0.1, config.availablePercent / 100));
    const targetAwayMinutesPerHour = (1 - targetAvail) * 60;

    const minBreak = Math.max(1, config.minBreakMinutes);
    const softCap = Math.max(minBreak, Math.round(targetAwayMinutesPerHour * 1.35));
    const maxBreak = Math.max(minBreak, Math.min(config.maxBreakMinutes, softCap));

    let minutes = this.randomBetween(minBreak, maxBreak);

    const rolling = this.computeRollingRatio(now, targetAvail);
    if (rolling > targetAvail + 0.06) {
      minutes *= 1.15;
    } else if (rolling < targetAvail - 0.06) {
      minutes *= 0.85;
    }

    const clampedMinutes = Math.max(1, Math.min(45, minutes));
    return Math.round(clampedMinutes * MINUTE_MS);
  }

  private pickAvailableDurationMs(now: number, config: SimulationConfig): number {
    const targetAvail = Math.min(0.95, Math.max(0.1, config.availablePercent / 100));
    const targetAwayMinutesPerHour = (1 - targetAvail) * 60;

    const minBreak = Math.max(1, config.minBreakMinutes);
    const softCap = Math.max(minBreak, Math.round(targetAwayMinutesPerHour * 1.35));
    const maxBreak = Math.max(minBreak, Math.min(config.maxBreakMinutes, softCap));
    const avgBreak = (minBreak + maxBreak) / 2;

    const baselineMinutes = avgBreak * (targetAvail / (1 - targetAvail));
    const jitterFactor = this.randomBetween(0.75, 1.25);
    let minutes = baselineMinutes * jitterFactor;

    const rolling = this.computeRollingRatio(now, targetAvail);
    if (rolling < targetAvail - 0.05) {
      minutes *= 1.2;
    } else if (rolling > targetAvail + 0.05) {
      minutes *= 0.82;
    }

    const clampedMinutes = Math.max(1.5, Math.min(120, minutes));
    return Math.round(clampedMinutes * MINUTE_MS);
  }

  private recordHistorySegment(status: SimulatedStatus, start: number, end: number): void {
    if (end <= start) {
      return;
    }
    this.history.push({ status, start, end });
  }

  private pruneHistory(now: number): void {
    const cutoff = now - ROLLING_WINDOW_MS;
    while (this.history.length > 0 && (this.history[0]?.end ?? 0) <= cutoff) {
      this.history.shift();
    }
  }

  private computeRollingRatio(now: number, fallbackRatio: number): number {
    const windowStart = now - ROLLING_WINDOW_MS;
    let availMs = 0;
    let totalMs = 0;

    for (const seg of this.history) {
      const start = Math.max(windowStart, seg.start);
      const end = Math.min(now, seg.end);
      if (end > start) {
        const span = end - start;
        totalMs += span;
        if (seg.status === 'Available') {
          availMs += span;
        }
      }
    }

    if (this.phaseStartedAt > 0 && now > this.phaseStartedAt) {
      const activeStart = Math.max(windowStart, this.phaseStartedAt);
      if (now > activeStart) {
        const span = now - activeStart;
        totalMs += span;
        if (this.currentStatus === 'Available') {
          availMs += span;
        }
      }
    }

    if (totalMs < 5 * MINUTE_MS) {
      return fallbackRatio;
    }
    return availMs / totalMs;
  }

  getMeterSnapshot(
    now: number,
    config: SimulationConfig,
    bucketCount = 60,
  ): SimulationMeterSnapshot {
    const safeCount = Math.max(12, Math.min(120, Math.round(bucketCount)));
    const bucketMs = ROLLING_WINDOW_MS / safeCount;
    const windowStart = now - ROLLING_WINDOW_MS;
    const buckets: SimulationBucketState[] = [];

    for (let i = 0; i < safeCount; i++) {
      const bStart = windowStart + i * bucketMs;
      const bEnd = bStart + bucketMs;
      let availMs = 0;
      let awayMs = 0;

      for (const seg of this.history) {
        const s = Math.max(bStart, seg.start);
        const e = Math.min(bEnd, seg.end);
        if (e > s) {
          if (seg.status === 'Available') {
            availMs += e - s;
          } else {
            awayMs += e - s;
          }
        }
      }

      if (this.phaseStartedAt > 0 && now > this.phaseStartedAt) {
        const s = Math.max(bStart, this.phaseStartedAt);
        const e = Math.min(bEnd, now);
        if (e > s) {
          if (this.currentStatus === 'Available') {
            availMs += e - s;
          } else {
            awayMs += e - s;
          }
        }
      }

      if (availMs === 0 && awayMs === 0) {
        buckets.push('untracked');
      } else {
        buckets.push(availMs >= awayMs ? 'Available' : 'Away');
      }
    }

    const ratio = this.computeRollingRatio(now, config.availablePercent / 100);
    return {
      targetPercent: config.availablePercent,
      rollingPercent: Math.round(ratio * 100),
      buckets,
    };
  }

  private randomBetween(min: number, max: number): number {
    if (max <= min) {
      return min;
    }
    return min + this.random() * (max - min);
  }
}
