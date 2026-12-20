import { DomainValidationError } from '../types.js';
import type { Money } from '../value-objects/Money.js';
import type { WorkInterval } from '../value-objects/WorkInterval.js';

export interface TimecardProps {
  readonly id: string;
  readonly employeeId: string;
  readonly hourlyRate: Money;
  readonly intervals: readonly WorkInterval[];
  /**
   * IDs of intervals from a prior pay period that fall in a workweek shared with this
   * period. They count toward overtime thresholds, consecutive-day streaks and the
   * regular rate, but were already paid and produce no pay lines here.
   */
  readonly carryInIntervalIds?: readonly string[];
  /**
   * Longest single interval accepted, in minutes (default 1440 = 24h). Longer intervals are
   * almost always missed clock-outs and are rejected rather than paid.
   */
  readonly maxIntervalMinutes?: number;
}

export const DEFAULT_MAX_INTERVAL_MINUTES = 1440;

export class Timecard {
  public readonly id: string;
  public readonly employeeId: string;
  public readonly hourlyRate: Money;
  public readonly intervals: readonly WorkInterval[];
  public readonly carryInIntervalIds: ReadonlySet<string>;

  private constructor(props: TimecardProps) {
    this.id = props.id;
    this.employeeId = props.employeeId;
    this.hourlyRate = props.hourlyRate;
    this.intervals = props.intervals;
    this.carryInIntervalIds = new Set(props.carryInIntervalIds ?? []);
  }

  static create(props: TimecardProps): Timecard {
    if (!props.id || props.id.trim().length === 0) {
      throw new DomainValidationError('Timecard id must be a non-empty string');
    }
    if (!props.employeeId || props.employeeId.trim().length === 0) {
      throw new DomainValidationError('Timecard employeeId must be a non-empty string');
    }
    if (props.hourlyRate.isNegative()) {
      throw new DomainValidationError(
        `Timecard hourlyRate cannot be negative: ${props.hourlyRate.toDecimalString()}`,
      );
    }

    const maxIntervalMinutes = props.maxIntervalMinutes ?? DEFAULT_MAX_INTERVAL_MINUTES;
    if (!Number.isFinite(maxIntervalMinutes) || maxIntervalMinutes <= 0) {
      throw new DomainValidationError(
        `Timecard maxIntervalMinutes must be a positive number, received: ${maxIntervalMinutes}`,
      );
    }
    for (const interval of props.intervals) {
      if (interval.durationMinutes() > maxIntervalMinutes) {
        throw new DomainValidationError(
          `WorkInterval "${interval.id}" lasts ${interval.durationMinutes() / 60}h, longer than the ${maxIntervalMinutes / 60}h maximum (likely a missed clock-out)`,
        );
      }
    }

    // Check duplicate interval IDs
    const seenIds = new Set<string>();
    for (const interval of props.intervals) {
      if (seenIds.has(interval.id)) {
        throw new DomainValidationError(`Duplicate WorkInterval id in timecard: "${interval.id}"`);
      }
      seenIds.add(interval.id);
    }
    for (const carryInId of props.carryInIntervalIds ?? []) {
      if (!seenIds.has(carryInId)) {
        throw new DomainValidationError(`Unknown carry-in interval id: "${carryInId}"`);
      }
    }

    // Sort deterministically by (startMillis, endMillis, id)
    const sorted = [...props.intervals].sort((a, b) => {
      const startDiff = a.startMillis() - b.startMillis();
      if (startDiff !== 0) return startDiff;
      const endDiff = a.endMillis() - b.endMillis();
      if (endDiff !== 0) return endDiff;
      return a.id.localeCompare(b.id);
    });

    // Reject overlapping intervals of any kind: worked, PTO and unworked holiday time
    // covering the same minutes would be paid twice.
    let latestEnding: WorkInterval | undefined;
    for (const interval of sorted) {
      if (latestEnding && interval.startMillis() < latestEnding.endMillis()) {
        const kinds =
          latestEnding.kind === interval.kind
            ? interval.kind
            : `${latestEnding.kind} and ${interval.kind}`;
        throw new DomainValidationError(
          `Overlapping ${kinds} intervals: "${latestEnding.id}" and "${interval.id}"`,
        );
      }
      if (!latestEnding || interval.endMillis() > latestEnding.endMillis()) {
        latestEnding = interval;
      }
    }

    return new Timecard({
      ...props,
      intervals: Object.freeze(sorted),
    });
  }
}
