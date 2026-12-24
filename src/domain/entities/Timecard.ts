import { DomainValidationError } from '../types.js';
import {
  validateBonus,
  validateWorkweekHours,
  type NondiscretionaryBonus,
  type WorkweekHours,
} from '../value-objects/Bonus.js';
import { validateAdditionalEarning, type AdditionalEarning } from '../value-objects/AdditionalEarning.js';
import type { Money } from '../value-objects/Money.js';
import type { Salary } from '../value-objects/Salary.js';
import { validateWorkdayFacts, type WorkdayFacts } from '../value-objects/WorkdayFacts.js';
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
  /** Nondiscretionary bonuses paid in this pay run. */
  readonly bonuses?: readonly NondiscretionaryBonus[];
  /**
   * Hours of earlier workweeks that a bonus was earned in, for the bonus overtime true-up.
   * Must not repeat a workweek this timecard has intervals in.
   */
  readonly priorWorkweeks?: readonly WorkweekHours[];
  /** Break, schedule and reporting facts per workday, for break and shift premiums. */
  readonly workdays?: readonly WorkdayFacts[];
  /** Shift differentials, commissions, piece rates, service charges and tips. */
  readonly additionalEarnings?: readonly AdditionalEarning[];
  /** Set for a salaried employee; hourlyRate is then the salary's hourly equivalent. */
  readonly salary?: Salary;
}

export const DEFAULT_MAX_INTERVAL_MINUTES = 1440;

export class Timecard {
  public readonly id: string;
  public readonly employeeId: string;
  public readonly hourlyRate: Money;
  public readonly intervals: readonly WorkInterval[];
  public readonly carryInIntervalIds: ReadonlySet<string>;
  public readonly bonuses: readonly NondiscretionaryBonus[];
  public readonly priorWorkweeks: readonly WorkweekHours[];
  public readonly workdays: readonly WorkdayFacts[];
  public readonly additionalEarnings: readonly AdditionalEarning[];
  public readonly salary: Salary | undefined;

  private constructor(props: TimecardProps) {
    this.id = props.id;
    this.employeeId = props.employeeId;
    this.hourlyRate = props.hourlyRate;
    this.intervals = props.intervals;
    this.carryInIntervalIds = new Set(props.carryInIntervalIds ?? []);
    this.bonuses = props.bonuses ?? [];
    this.priorWorkweeks = props.priorWorkweeks ?? [];
    this.workdays = props.workdays ?? [];
    this.additionalEarnings = props.additionalEarnings ?? [];
    this.salary = props.salary;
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

    if (props.salary) {
      for (const i of props.intervals) {
        if (i.hourlyRateMinor !== undefined || i.paidByOutput || i.tipCreditMinor > 0) {
          throw new DomainValidationError(
            `Entry "${i.id}" has its own pay (a rate, paidByOutput or a tip credit), but the employee is paid by salary`,
          );
        }
      }
      if (props.salary.isExempt && (props.workdays ?? []).length > 0) {
        throw new DomainValidationError(
          'workdays gives break and shift facts, which do not apply to an exempt employee',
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

    const bonusIds = new Set<string>();
    for (const bonus of props.bonuses ?? []) {
      validateBonus(bonus);
      if (bonusIds.has(bonus.id)) {
        throw new DomainValidationError(`Duplicate bonus id in timecard: "${bonus.id}"`);
      }
      bonusIds.add(bonus.id);
    }
    const workedIds = new Set(props.intervals.filter((i) => i.kind === 'WORKED').map((i) => i.id));
    const earningIds = new Set<string>();
    for (const earning of props.additionalEarnings ?? []) {
      validateAdditionalEarning(earning);
      if (earningIds.has(earning.id)) {
        throw new DomainValidationError(`Duplicate additional earning id in timecard: "${earning.id}"`);
      }
      earningIds.add(earning.id);
      for (const entryId of earning.entryIds ?? []) {
        if (!workedIds.has(entryId)) {
          throw new DomainValidationError(
            `Additional earning "${earning.id}" names "${entryId}", which is not a worked entry`,
          );
        }
      }
    }
    const priorKeys = new Set<string>();
    for (const week of props.priorWorkweeks ?? []) {
      validateWorkweekHours(week, 'priorWorkweeks');
      if (priorKeys.has(week.workweekKey)) {
        throw new DomainValidationError(`priorWorkweeks lists workweek ${week.workweekKey} twice`);
      }
      priorKeys.add(week.workweekKey);
    }

    validateWorkdayFacts(props.workdays ?? []);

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
      bonuses: Object.freeze([...(props.bonuses ?? [])].sort((a, b) => a.id.localeCompare(b.id))),
      additionalEarnings: Object.freeze(
        [...(props.additionalEarnings ?? [])].sort((a, b) => a.id.localeCompare(b.id)),
      ),
      priorWorkweeks: Object.freeze(
        [...(props.priorWorkweeks ?? [])].sort((a, b) => a.workweekKey.localeCompare(b.workweekKey)),
      ),
    });
  }
}
