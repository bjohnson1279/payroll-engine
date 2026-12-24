import { DomainValidationError } from '../types.js';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export type MealPeriodNumber = 'FIRST' | 'SECOND';

/**
 * What time entries alone cannot show about one workday, for jurisdictions with break and
 * shift premiums (JurisdictionPolicy.shiftPremiums). A shift that runs past midnight belongs
 * to the date it began.
 */
export interface WorkdayFacts {
  /** Local YYYY-MM-DD date. */
  readonly date: string;
  /**
   * Absent: judged from the gaps between worked entries. PROVIDED: compliant meal periods were
   * provided even if the entries do not show them (the employee chose to skip or delay one, or
   * a valid on-duty meal agreement applies). NOT_PROVIDED: a recorded meal was not a real one
   * (e.g. the employee was not relieved of all duty).
   */
  readonly mealPeriod?: 'PROVIDED' | 'NOT_PROVIDED';
  /** Meal periods waived by mutual consent; honored only within the rule's hour limits. */
  readonly waivedMealPeriods?: readonly MealPeriodNumber[];
  /** At least one required rest period was not provided. Never inferred: rest periods are paid time. */
  readonly missedRestPeriod?: boolean;
  /** The employee reported for work and was scheduled for this long. Leave out if they did not report. */
  readonly scheduledMinutes?: number;
  /**
   * The employee was required to report a second time that day; these are the entries worked
   * on that second report. Empty: they reported and were given no work.
   */
  readonly secondReportEntryIds?: readonly string[];
  /** No reporting time pay is due (utility failure, act of God, civil authority, employee left by choice, paid standby). */
  readonly reportingTimeExempt?: boolean;
  /** Unpaid gaps were the employee's choice, or the employee lives at the workplace. */
  readonly splitShiftExempt?: boolean;
  /** The date falls in the prior pay period: counted for bonus true-ups but not paid here. */
  readonly isCarryIn?: boolean;
}

export function validateWorkdayFacts(workdays: readonly WorkdayFacts[]): void {
  const seen = new Set<string>();
  for (const day of workdays) {
    if (!ISO_DATE.test(day.date)) {
      throw new DomainValidationError(`workdays date must be YYYY-MM-DD: "${day.date}"`);
    }
    if (seen.has(day.date)) {
      throw new DomainValidationError(`workdays lists ${day.date} twice`);
    }
    seen.add(day.date);
    if (
      day.scheduledMinutes !== undefined &&
      (!Number.isInteger(day.scheduledMinutes) || day.scheduledMinutes <= 0)
    ) {
      throw new DomainValidationError(`workdays ${day.date} scheduledMinutes must be a positive integer`);
    }
  }
}
