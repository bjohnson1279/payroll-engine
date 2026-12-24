import { Decimal } from 'decimal.js';
import { DateTime } from 'luxon';
import {
  DomainValidationError,
  type PayFrequency,
  type RoundingMode,
  type SalaryExemption,
  type UnpaidAbsenceReason,
} from '../types.js';
import { Money } from './Money.js';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_WEEKLY_MINUTES = 2400;

const FREQUENCIES: Readonly<
  Record<PayFrequency, { periodsPerYear: number; minDays: number; maxDays: number }>
> = {
  WEEKLY: { periodsPerYear: 52, minDays: 7, maxDays: 7 },
  BIWEEKLY: { periodsPerYear: 26, minDays: 14, maxDays: 14 },
  SEMI_MONTHLY: { periodsPerYear: 24, minDays: 13, maxDays: 16 },
  MONTHLY: { periodsPerYear: 12, minDays: 28, maxDays: 31 },
};

export interface UnpaidAbsence {
  /** Local YYYY-MM-DD date; must be a scheduled workday. */
  readonly date: string;
  /** Leave out for the whole workday. */
  readonly minutes?: number;
  /** Required for exempt employees, whose salary may only be reduced on certain grounds. */
  readonly reason?: UnpaidAbsenceReason;
}

/** A salary as agreed. Give either amountMinor or annualMinor. */
export interface SalaryTerms {
  /** Salary for one full pay period. */
  readonly amountMinor?: number;
  readonly annualMinor?: number;
  readonly payFrequency: PayFrequency;
  readonly exemption: SalaryExemption;
  /** Hours a week the salary is agreed to cover, in minutes (default 2400 = 40h). */
  readonly weeklyMinutes?: number;
  /** ISO weekdays (1 = Monday ... 7 = Sunday) normally worked (default Monday to Friday). */
  readonly scheduledDaysOfWeek?: readonly number[];
  /** First and last day of employment, where they fall in the pay period. */
  readonly employedFrom?: string;
  readonly employedThrough?: string;
  /**
   * Time off without pay. A date in the 7 days before the pay period describes a workweek shared
   * with it, and is not deducted again.
   */
  readonly unpaidAbsences?: readonly UnpaidAbsence[];
}

export interface SalaryProps extends SalaryTerms {
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly currency: string;
  readonly roundingMode: RoundingMode;
}

export function datesBetween(start: string, end: string): string[] {
  const dates: string[] = [];
  for (let d = DateTime.fromISO(start); d <= DateTime.fromISO(end); d = d.plus({ days: 1 })) {
    dates.push(d.toISODate()!);
  }
  return dates;
}

export class Salary {
  public readonly weeklyMinutes: number;
  public readonly unpaidAbsences: readonly UnpaidAbsence[];
  /** The salary for one full pay period. */
  public readonly periodAmount: Money;
  public readonly periodsPerYear: number;
  private readonly scheduledDays: ReadonlySet<number>;

  private constructor(private readonly props: SalaryProps) {
    const { periodsPerYear } = FREQUENCIES[props.payFrequency];
    this.periodsPerYear = periodsPerYear;
    this.weeklyMinutes = props.weeklyMinutes ?? DEFAULT_WEEKLY_MINUTES;
    this.scheduledDays = new Set(props.scheduledDaysOfWeek ?? [1, 2, 3, 4, 5]);
    this.unpaidAbsences = [...(props.unpaidAbsences ?? [])].sort((a, b) => a.date.localeCompare(b.date));
    const rounding =
      props.roundingMode === 'HALF_EVEN' ? Decimal.ROUND_HALF_EVEN : Decimal.ROUND_HALF_UP;
    this.periodAmount = Money.fromMinorUnits(
      props.amountMinor ??
        new Decimal(props.annualMinor!).div(periodsPerYear).toDecimalPlaces(0, rounding).toNumber(),
      props.currency,
    );
  }

  static create(props: SalaryProps): Salary {
    const fail = (message: string): never => {
      throw new DomainValidationError(`salary ${message}`);
    };
    if ((props.amountMinor === undefined) === (props.annualMinor === undefined)) {
      fail('must give either amountMinor or annualMinor');
    }
    if ((props.amountMinor ?? props.annualMinor)! <= 0) fail('amount must be positive');

    const { minDays, maxDays } = FREQUENCIES[props.payFrequency];
    const days = datesBetween(props.periodStart, props.periodEnd).length;
    if (days < minDays || days > maxDays) {
      fail(
        `is ${props.payFrequency}, but payPeriod is ${days} days long. For someone employed for part of a pay period, give the full period and employedFrom or employedThrough`,
      );
    }

    const weeklyMinutes = props.weeklyMinutes ?? DEFAULT_WEEKLY_MINUTES;
    if (!Number.isInteger(weeklyMinutes) || weeklyMinutes <= 0) fail('weeklyMinutes must be a positive whole number');
    if (props.exemption === 'NONE' && weeklyMinutes > DEFAULT_WEEKLY_MINUTES) {
      fail('can cover at most 40 hours a week for an employee who earns overtime: overtime is owed on top of it');
    }
    const scheduled = props.scheduledDaysOfWeek;
    if (
      scheduled !== undefined &&
      (scheduled.length === 0 ||
        new Set(scheduled).size !== scheduled.length ||
        scheduled.some((d) => !Number.isInteger(d) || d < 1 || d > 7))
    ) {
      fail('scheduledDaysOfWeek must list different weekdays from 1 (Monday) to 7 (Sunday)');
    }
    for (const date of [props.employedFrom, props.employedThrough]) {
      if (date !== undefined && !ISO_DATE.test(date)) fail(`date "${date}" must be YYYY-MM-DD`);
    }

    const salary = new Salary(props);
    if (salary.employedWorkdays().length === 0) {
      fail(`cannot be paid: not employed on any scheduled workday of payPeriod ${props.periodStart}..${props.periodEnd}`);
    }
    salary.validateAbsences(fail);
    return salary;
  }

  private validateAbsences(fail: (message: string) => never): void {
    const earliest = DateTime.fromISO(this.props.periodStart).minus({ days: 7 }).toISODate()!;
    const seen = new Set<string>();
    for (const { date, minutes, reason } of this.unpaidAbsences) {
      if (!ISO_DATE.test(date) || date < earliest || date > this.props.periodEnd) {
        fail(`unpaidAbsences date ${date} is outside the pay period and the 7 days before it`);
      }
      if (seen.has(date)) fail(`unpaidAbsences lists ${date} twice`);
      seen.add(date);
      if (!this.isWorkday(date)) fail(`unpaidAbsences date ${date} is not a scheduled workday`);
      if (!this.isEmployed(date)) fail(`unpaidAbsences date ${date} is outside the dates employed`);
      if (minutes !== undefined && (!Number.isInteger(minutes) || minutes <= 0 || this.dayMinutes.lt(minutes))) {
        fail(`unpaidAbsences minutes on ${date} must be a whole number from 1 to ${this.dayMinutes.floor()}`);
      }
      if (this.isExempt && reason === undefined) fail(`unpaidAbsences on ${date} needs a reason for an exempt employee`);
    }
  }

  get exemption(): SalaryExemption {
    return this.props.exemption;
  }

  get isExempt(): boolean {
    return this.props.exemption !== 'NONE';
  }

  get periodStart(): string {
    return this.props.periodStart;
  }

  get periodEnd(): string {
    return this.props.periodEnd;
  }

  /** Scheduled time in one workday. */
  get dayMinutes(): Decimal {
    return new Decimal(this.weeklyMinutes).div(this.scheduledDays.size);
  }

  get weeklyMinorExact(): Decimal {
    return new Decimal(this.props.annualMinor ?? this.props.amountMinor! * this.periodsPerYear).div(52);
  }

  /** Weekly salary over the hours it covers (29 CFR 778.113). Zero for exempt employees. */
  get hourlyMinorExact(): Decimal {
    return this.isExempt ? new Decimal(0) : this.weeklyMinorExact.div(new Decimal(this.weeklyMinutes).div(60));
  }

  /** hourlyMinorExact rounded up to the cent, so rounding never lowers overtime. */
  get hourlyRate(): Money {
    return Money.fromMinorUnits(
      this.hourlyMinorExact.toDecimalPlaces(0, Decimal.ROUND_UP).toNumber(),
      this.props.currency,
    );
  }

  /** Pay for one scheduled workday, by its share of the pay period and of the week. */
  get dayMinorExact(): { readonly ofPeriod: Decimal; readonly ofWeek: Decimal } {
    return {
      ofPeriod: new Decimal(this.periodAmount.minorUnits).div(this.periodWorkdays().length),
      ofWeek: this.weeklyMinorExact.div(this.scheduledDays.size),
    };
  }

  isWorkday(date: string): boolean {
    return this.scheduledDays.has(DateTime.fromISO(date).weekday);
  }

  isEmployed(date: string): boolean {
    const { employedFrom, employedThrough } = this.props;
    return (employedFrom ?? date) <= date && date <= (employedThrough ?? date);
  }

  periodWorkdays(): string[] {
    return datesBetween(this.periodStart, this.periodEnd).filter((d) => this.isWorkday(d));
  }

  employedWorkdays(): string[] {
    return this.periodWorkdays().filter((d) => this.isEmployed(d));
  }
}
