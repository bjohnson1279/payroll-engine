import { Decimal } from 'decimal.js';
import { DomainValidationError, type BonusAllocationMethod, type BonusType } from '../types.js';
import type { Money } from './Money.js';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DECIMAL = /^\d+(\.\d+)?$/;

/** Largest percentOfEarnings accepted; a higher value is almost certainly a units mistake. */
export const MAX_PERCENT_OF_EARNINGS = 100;

/**
 * A nondiscretionary bonus paid in this pay run (29 CFR §778.211: promised or expected,
 * e.g. attendance, production, safety, retention). It must be included in the regular rate
 * of every workweek it was earned in, so overtime worked in those weeks owes more.
 */
export interface NondiscretionaryBonus {
  readonly id: string;
  /** Bonus amount. Required, except for PERCENT_OF_TOTAL_EARNINGS, where it must be absent. */
  readonly amount?: Money;
  readonly bonusType: BonusType;
  /**
   * PERCENT_OF_TOTAL_EARNINGS only: the percentage (e.g. "10" for 10%) of each earned
   * workweek's total earnings, overtime pay included, that the bonus pays.
   */
  readonly percentOfEarnings?: string;
  /** Local YYYY-MM-DD date the bonus is paid; dates the bonus pay line. */
  readonly paidOn: string;
  /**
   * Workweeks (keys = local start date of the workweek) over which the bonus was earned.
   * Each must be a workweek of this timecard or be supplied in the timecard's
   * priorWorkweeks. A bonus earned in a single week lists just that week.
   */
  readonly earnedWorkweekKeys: readonly string[];
  /**
   * How to spread the bonus across its workweeks. Default EQUAL_PER_WEEK. Not used for
   * PERCENT_OF_TOTAL_EARNINGS, which is computed week by week.
   */
  readonly allocation?: BonusAllocationMethod;
  readonly description?: string;
}

export interface WorkweekOvertimeHours {
  /** Overtime multiplier the hours were paid at, e.g. "1.5" or "2.0". */
  readonly multiplier: string;
  readonly minutes: number;
  /**
   * Of `minutes`, those in overtime categories that a creditable worked-holiday premium may
   * offset (OFFSET_WEEKLY_OT mode). Present only when that mode applies; absent means none.
   */
  readonly creditableMinutes?: number;
}

/**
 * Hours of one workweek, enough to recompute the overtime a bonus adds to it. The engine
 * keeps no history, so for weeks before this pay run the caller supplies these, normally by
 * storing the `workweekHours` of each PayStatement and passing them back.
 */
export interface WorkweekHours {
  readonly workweekKey: string;
  /** All hours worked in the workweek, overtime included (excludes PTO and unworked holidays). */
  readonly workedMinutes: number;
  /** Worked minutes paid at an overtime multiplier, grouped by multiplier. */
  readonly overtime: readonly WorkweekOvertimeHours[];
  /**
   * Straight-time plus overtime earnings of the workweek in minor units: the base of a
   * PERCENT_OF_TOTAL_EARNINGS bonus (29 CFR 778.210). Shift differentials, commissions, piece
   * rates and service charges count. Bonus overtime true-ups count as
   * overtime pay. Pay left out of the regular rate is left out here too (PTO, unworked holiday
   * pay unless the policy includes it, worked-holiday premium of 1.5x or more, tips), as are bonus
   * payments; holiday credit offsets are not deducted. Needed for a percentage bonus earned in
   * the week.
   */
  readonly totalEarningsMinor?: number;
  /**
   * Creditable worked-holiday premium (OFFSET_WEEKLY_OT mode) not yet used to offset overtime
   * in the week, in minor units. A later bonus overtime true-up for the week is offset by it.
   */
  readonly unusedHolidayCreditMinor?: number;
  /**
   * Meal, rest and reporting-time premium hours of the week, in minutes, and what was paid for
   * them. They are paid at the regular rate, so a later bonus earned in the week raises them.
   */
  readonly premiumPayMinutes?: number;
  readonly premiumPayMinor?: number;
}

export function overtimeMinutesOf(week: WorkweekHours): number {
  return week.overtime.reduce((sum, o) => sum + o.minutes, 0);
}

export function validateWorkweekHours(week: WorkweekHours, label: string): void {
  if (!ISO_DATE.test(week.workweekKey)) {
    throw new DomainValidationError(`${label} workweekKey must be YYYY-MM-DD: "${week.workweekKey}"`);
  }
  if (!Number.isInteger(week.workedMinutes) || week.workedMinutes < 0) {
    throw new DomainValidationError(
      `${label} ${week.workweekKey} workedMinutes must be a non-negative integer`,
    );
  }
  for (const o of week.overtime) {
    if (!DECIMAL.test(o.multiplier) || new Decimal(o.multiplier).lte(1)) {
      throw new DomainValidationError(
        `${label} ${week.workweekKey} overtime multiplier must be a decimal above 1: "${o.multiplier}"`,
      );
    }
    if (!Number.isInteger(o.minutes) || o.minutes < 0) {
      throw new DomainValidationError(
        `${label} ${week.workweekKey} overtime minutes must be a non-negative integer`,
      );
    }
    if (
      o.creditableMinutes !== undefined &&
      (!Number.isInteger(o.creditableMinutes) || o.creditableMinutes < 0 || o.creditableMinutes > o.minutes)
    ) {
      throw new DomainValidationError(
        `${label} ${week.workweekKey} creditableMinutes must be a non-negative integer no larger than minutes`,
      );
    }
  }
  if (
    week.totalEarningsMinor !== undefined &&
    (!Number.isInteger(week.totalEarningsMinor) || week.totalEarningsMinor < 0)
  ) {
    throw new DomainValidationError(
      `${label} ${week.workweekKey} totalEarningsMinor must be a non-negative integer`,
    );
  }
  if (
    week.unusedHolidayCreditMinor !== undefined &&
    (!Number.isInteger(week.unusedHolidayCreditMinor) || week.unusedHolidayCreditMinor < 0)
  ) {
    throw new DomainValidationError(
      `${label} ${week.workweekKey} unusedHolidayCreditMinor must be a non-negative integer`,
    );
  }
  if ((week.premiumPayMinutes ?? 0) < 0 || (week.premiumPayMinor ?? 0) < 0) {
    throw new DomainValidationError(
      `${label} ${week.workweekKey} premiumPayMinutes and premiumPayMinor must not be negative`,
    );
  }
  if ((week.premiumPayMinutes === undefined) !== (week.premiumPayMinor === undefined)) {
    throw new DomainValidationError(
      `${label} ${week.workweekKey} must give premiumPayMinutes and premiumPayMinor together`,
    );
  }
  if (overtimeMinutesOf(week) > week.workedMinutes) {
    throw new DomainValidationError(
      `${label} ${week.workweekKey} has more overtime minutes than worked minutes`,
    );
  }
}

export function validateBonus(bonus: NondiscretionaryBonus): void {
  if (!bonus.id || bonus.id.trim().length === 0) {
    throw new DomainValidationError('Bonus id must be a non-empty string');
  }
  if (bonus.bonusType === 'PERCENT_OF_TOTAL_EARNINGS') {
    if (bonus.amount !== undefined) {
      throw new DomainValidationError(
        `Bonus "${bonus.id}" is PERCENT_OF_TOTAL_EARNINGS: give percentOfEarnings, not an amount; the engine computes the amount`,
      );
    }
    const pct = bonus.percentOfEarnings;
    if (
      pct === undefined ||
      !DECIMAL.test(pct) ||
      new Decimal(pct).lte(0) ||
      new Decimal(pct).gt(MAX_PERCENT_OF_EARNINGS)
    ) {
      throw new DomainValidationError(
        `Bonus "${bonus.id}" percentOfEarnings must be a decimal above 0 and at most ${MAX_PERCENT_OF_EARNINGS}`,
      );
    }
    if (bonus.allocation !== undefined) {
      throw new DomainValidationError(
        `Bonus "${bonus.id}" is PERCENT_OF_TOTAL_EARNINGS, which is computed per workweek; allocation does not apply`,
      );
    }
  } else {
    if (bonus.percentOfEarnings !== undefined) {
      throw new DomainValidationError(
        `Bonus "${bonus.id}" has percentOfEarnings, which only applies to bonusType PERCENT_OF_TOTAL_EARNINGS`,
      );
    }
    if (bonus.amount === undefined || bonus.amount.minorUnits <= 0) {
      throw new DomainValidationError(`Bonus "${bonus.id}" amount must be positive`);
    }
  }
  if (!ISO_DATE.test(bonus.paidOn)) {
    throw new DomainValidationError(`Bonus "${bonus.id}" paidOn must be YYYY-MM-DD`);
  }
  if (bonus.earnedWorkweekKeys.length === 0) {
    throw new DomainValidationError(`Bonus "${bonus.id}" must list at least one earned workweek`);
  }
  const seen = new Set<string>();
  for (const key of bonus.earnedWorkweekKeys) {
    if (!ISO_DATE.test(key)) {
      throw new DomainValidationError(`Bonus "${bonus.id}" workweek key must be YYYY-MM-DD: "${key}"`);
    }
    if (seen.has(key)) {
      throw new DomainValidationError(`Bonus "${bonus.id}" lists workweek ${key} twice`);
    }
    seen.add(key);
  }
}
