import { Decimal } from 'decimal.js';
import { DateTime } from 'luxon';
import type { Timecard } from '../entities/Timecard.js';
import { DomainValidationError, type PayCategory } from '../types.js';
import type { AuditEntry } from '../value-objects/AuditEntry.js';
import type {
  ExemptSalaryRule,
  PolicyConfig,
  WeeklySalaryStep,
  WorkweekConfig,
} from '../value-objects/PolicyConfig.js';
import { datesBetween, type Salary, type UnpaidAbsence } from '../value-objects/Salary.js';
import type { WorkInterval } from '../value-objects/WorkInterval.js';
import { applicableMinimumWage } from './minimumWage.js';
import type { ClassifiedSlice } from './OvertimeClassifier.js';
import { resolveWorkweekKey } from './WorkdaySegmenter.js';

export const SALARY_RULE_ID = 'SALARY_PAYMENT';
export const SALARY_REGULAR_RATE_RULE_ID = 'FLSA_778_113_SALARY_REGULAR_RATE';
export const EXEMPT_STATUS_RULE_ID = 'FLSA_541_EXEMPT_STATUS';
export const EXEMPT_DEDUCTION_RULE_ID = 'FLSA_541_602_SALARY_DEDUCTION';
export const UNPAID_ABSENCE_RULE_ID = 'SALARY_UNPAID_ABSENCE';

/** DLSE reads California law to bar docking an exempt salary for a suspension. */
const NO_SUSPENSION_DEDUCTION: ReadonlySet<string> = new Set(['US-CA']);

export interface SalaryPayItem {
  readonly category: Extract<PayCategory, 'SALARY' | 'SALARY_DEDUCTION'>;
  readonly workweekKey: string;
  readonly localDate: string;
  readonly minutes: number;
  readonly rateMinor: number;
  readonly amountMinorExact: Decimal;
  readonly ruleId: string;
  readonly explanation: string;
}

/** A slice of time, and whether the salary already pays its straight time. */
export interface SalariedSlice extends ClassifiedSlice {
  readonly coveredBySalary: boolean;
}

export interface SalaryResult {
  readonly items: readonly SalaryPayItem[];
  readonly slices: readonly SalariedSlice[];
  readonly auditEntries: readonly Omit<AuditEntry, 'sequence'>[];
  /** Salary earned in each workweek up to the end of the pay period, exact minor units. */
  readonly earnedByWeek: ReadonlyMap<string, Decimal>;
}

const dollars = (minor: Decimal | number): string => new Decimal(minor).div(100).toFixed(2);

function keyOfDate(date: string, workweek: WorkweekConfig): string {
  return resolveWorkweekKey(
    DateTime.fromISO(`${date}T12:00:00`, { zone: workweek.timezone }).toMillis(),
    workweek,
  );
}

/** Workweeks the salary pays for, whether or not any hours were recorded in them. */
export function salaryWorkweekKeys(salary: Salary, workweek: WorkweekConfig): string[] {
  const dates = datesBetween(salary.periodStart, salary.periodEnd).filter((d) => salary.isEmployed(d));
  return [...new Set(dates.map((d) => keyOfDate(d, workweek)))];
}

/** The rules for an exempt employee: no overtime, premiums, breaks or hourly minimum wage. */
export function withoutHourlyRules(policy: PolicyConfig): PolicyConfig {
  return {
    ...policy,
    jurisdiction: {
      ...policy.jurisdiction,
      dailyOvertimeTiers: [],
      dailyWageThreshold: undefined,
      weeklyOvertimeThresholdMinutes: Number.MAX_SAFE_INTEGER,
      consecutiveDayRule: undefined,
      consecutiveHoursRule: undefined,
      alternativeWorkweek: undefined,
      employerCoverage: undefined,
      minimumWage: undefined,
      flatSumBonusOvertime: undefined,
      shiftPremiums: undefined,
    },
    holiday: { ...policy.holiday, holidayDates: [] },
  };
}

function minimumOn(schedule: readonly WeeklySalaryStep[], date: string): number | undefined {
  return schedule
    .filter((s) => s.effectiveDate <= date)
    .reduce<WeeklySalaryStep | undefined>(
      (latest, s) => (latest && latest.effectiveDate > s.effectiveDate ? latest : s),
      undefined,
    )?.weeklyMinor;
}

const startDateOf = (interval: WorkInterval): string =>
  DateTime.fromMillis(interval.startMillis(), { zone: interval.timezone }).toISODate()!;

/**
 * Pays a salary: the pay-period amount, prorated for part of a period employed, less unpaid
 * absences.
 *
 * For an employee who earns overtime, the salary is straight time for an agreed number of hours a
 * week (29 CFR 778.113). Overtime is owed in full on top of it, and so is straight time for other
 * hours beyond the agreed ones. For an exempt employee it covers all hours, provided it meets the
 * jurisdiction's minimum and is reduced only as 29 CFR 541.602 allows.
 */
export class SalaryCalculator {
  /** @param slices classified time, before holiday premiums are applied. */
  calculate(
    salary: Salary,
    timecard: Timecard,
    policy: PolicyConfig,
    slices: readonly ClassifiedSlice[],
  ): SalaryResult {
    const auditEntries: Omit<AuditEntry, 'sequence'>[] = [];
    this.assertEmployed(salary, timecard);

    if (salary.isExempt) {
      const rule = policy.jurisdiction.exemptSalary;
      const salaryRequired = !rule?.notRequiredFor?.includes(salary.exemption);
      auditEntries.push({
        ruleId: EXEMPT_STATUS_RULE_ID,
        category: 'POLICY_DECISION',
        explanation: `Paid as exempt from overtime (${salary.exemption}), as the employer determined. The engine does not check the job duties the exemption depends on.`,
        metadata: { exemption: salary.exemption },
      });
      if (salaryRequired) {
        if (rule) this.assertExemptSalary(salary, policy, rule, auditEntries);
        this.assertAllowedDeductions(salary, timecard, policy);
        if (rule?.mustCoverMinimumWage) this.assertCoversMinimumWage(salary, timecard, policy, rule, slices);
      }
    } else {
      this.assertHourlyMinimumWage(salary, timecard, policy, slices);
      auditEntries.push({
        ruleId: SALARY_REGULAR_RATE_RULE_ID,
        category: 'POLICY_DECISION',
        explanation: `The salary comes to $${dollars(salary.weeklyMinorExact)} a week for ${salary.weeklyMinutes / 60}h, a regular rate of $${salary.hourlyRate.toDecimalString()}/hr (29 CFR 778.113, rounded up). It pays straight time for those hours; overtime and other hours beyond them are paid on top.`,
        metadata: {
          weeklySalaryMinorExact: salary.weeklyMinorExact.toString(),
          regularRateMinorExact: salary.hourlyMinorExact.toString(),
          weeklyMinutes: salary.weeklyMinutes,
        },
      });
    }

    const keys = new Set([
      ...salaryWorkweekKeys(salary, policy.workweek),
      ...slices.map((s) => s.workweekKey),
    ]);
    return {
      items: [
        ...this.salaryItems(salary, policy),
        ...this.uncoveredPriorHours(salary, timecard, policy, slices),
      ],
      slices: this.markCovered(salary, slices, policy.workweek),
      auditEntries,
      earnedByWeek: new Map(
        [...keys].map((key) => [
          key,
          salary.weeklyMinorExact
            .mul(this.coveredMinutes(salary, key, policy.workweek, { paidThrough: salary.periodEnd }))
            .div(salary.weeklyMinutes),
        ]),
      ),
    };
  }

  private assertEmployed(salary: Salary, timecard: Timecard): void {
    for (const interval of timecard.intervals) {
      const date = startDateOf(interval);
      if (!salary.isEmployed(date)) {
        throw new DomainValidationError(`Entry "${interval.id}" on ${date} is outside the dates employed`);
      }
    }
  }

  private salaryItems(salary: Salary, policy: PolicyConfig): SalaryPayItem[] {
    const full = new Decimal(salary.periodAmount.minorUnits);
    const workdays = salary.periodWorkdays().length;
    const employed = salary.employedWorkdays();
    const { ofPeriod, ofWeek } = salary.dayMinorExact;
    // Paying the higher daily share, and deducting the lower, never leaves a salary short.
    const earned =
      employed.length === workdays
        ? full
        : Decimal.min(full, Decimal.max(ofPeriod, ofWeek).mul(employed.length));
    const paid = this.round(earned, policy);
    const lastDate = datesBetween(salary.periodStart, salary.periodEnd)
      .filter((d) => salary.isEmployed(d))
      .at(-1)!;

    const items: SalaryPayItem[] = [
      {
        category: 'SALARY',
        workweekKey: keyOfDate(lastDate, policy.workweek),
        localDate: lastDate,
        minutes: 0,
        rateMinor: salary.periodAmount.minorUnits,
        amountMinorExact: earned,
        ruleId: SALARY_RULE_ID,
        explanation: `SALARY for ${salary.periodStart}..${salary.periodEnd}: $${dollars(full)}${employed.length < workdays ? `, for ${employed.length} of ${workdays} scheduled workdays employed` : ''}`,
      },
    ];

    const absences = salary.unpaidAbsences.filter((a) => a.date >= salary.periodStart);
    const nothingLeft =
      absences.filter((a) => this.shareOfDay(salary, a).gte(1)).length === employed.length;
    let exact = new Decimal(0);
    let deducted = new Decimal(0);
    absences.forEach((absence, i) => {
      exact = exact.add(Decimal.min(ofPeriod, ofWeek).mul(this.shareOfDay(salary, absence)));
      // Rounded on the running total, so the parts always add up.
      const total =
        nothingLeft && i === absences.length - 1 ? paid : Decimal.min(paid, this.round(exact, policy));
      const amount = total.minus(deducted);
      deducted = total;
      const minutes = absence.minutes ?? salary.dayMinutes.floor().toNumber();
      items.push({
        category: 'SALARY_DEDUCTION',
        workweekKey: keyOfDate(absence.date, policy.workweek),
        localDate: absence.date,
        minutes,
        rateMinor: this.round(amount.mul(60).div(minutes), policy).toNumber(),
        amountMinorExact: amount.neg(),
        ruleId: salary.isExempt ? EXEMPT_DEDUCTION_RULE_ID : UNPAID_ABSENCE_RULE_ID,
        explanation: `SALARY_DEDUCTION for ${absence.minutes === undefined ? 'the unpaid workday' : `${absence.minutes / 60}h unpaid`} on ${absence.date}${absence.reason ? ` (${absence.reason})` : ''}`,
      });
    });
    return items;
  }

  /**
   * In a workweek shared with the prior pay period, unpaid time in this one can shrink the hours
   * the salary covers below those already worked. That straight time is paid here.
   */
  private uncoveredPriorHours(
    salary: Salary,
    timecard: Timecard,
    policy: PolicyConfig,
    slices: readonly ClassifiedSlice[],
  ): SalaryPayItem[] {
    if (salary.isExempt) return [];
    const workedBefore = new Map<string, number>();
    for (const s of slices) {
      if (s.category !== 'REGULAR' || !timecard.carryInIntervalIds.has(s.sourceIntervalId)) continue;
      workedBefore.set(s.workweekKey, (workedBefore.get(s.workweekKey) ?? 0) + s.minutes);
    }
    return [...workedBefore].flatMap(([workweekKey, worked]) => {
      const thought = this.coveredMinutes(salary, workweekKey, policy.workweek, { knownBefore: salary.periodStart });
      const minutes = Math.min(worked, thought) - this.coveredMinutes(salary, workweekKey, policy.workweek);
      if (minutes <= 0) return [];
      const rateMinor = salary.hourlyRate.minorUnits;
      return [
        {
          category: 'SALARY' as const,
          workweekKey,
          localDate: salary.periodStart,
          minutes: 0,
          rateMinor,
          amountMinorExact: new Decimal(rateMinor).mul(minutes).div(60),
          ruleId: SALARY_REGULAR_RATE_RULE_ID,
          explanation: `SALARY: ${minutes / 60}h worked in workweek ${workweekKey} before ${salary.periodStart} that the salary no longer covers after unpaid time, at $${dollars(rateMinor)}/hr`,
        },
      ];
    }).sort((a, b) => a.workweekKey.localeCompare(b.workweekKey));
  }

  private shareOfDay(salary: Salary, absence: UnpaidAbsence): Decimal {
    return absence.minutes === undefined
      ? new Decimal(1)
      : new Decimal(absence.minutes).div(salary.dayMinutes);
  }

  /** Minutes of a workweek the salary pays for: the agreed hours less unpaid and unemployed time. */
  private coveredMinutes(
    salary: Salary,
    workweekKey: string,
    workweek: WorkweekConfig,
    options: { paidThrough?: string; knownBefore?: string } = {},
  ): number {
    const absences = new Map(salary.unpaidAbsences.map((a) => [a.date, a]));
    const { paidThrough, knownBefore } = options;
    let lost = new Decimal(0);
    const weekEnd = DateTime.fromISO(workweekKey).plus({ days: 7 }).toISODate()!;
    for (const date of datesBetween(workweekKey, weekEnd)) {
      if (keyOfDate(date, workweek) !== workweekKey || !salary.isWorkday(date)) continue;
      if (knownBefore !== undefined && date >= knownBefore) continue;
      const absence = absences.get(date);
      if (!salary.isEmployed(date) || (paidThrough !== undefined && date > paidThrough)) {
        lost = lost.add(salary.dayMinutes);
      } else if (absence) {
        lost = lost.add(this.shareOfDay(salary, absence).mul(salary.dayMinutes));
      }
    }
    return new Decimal(salary.weeklyMinutes).minus(lost).floor().toNumber();
  }

  /** Splits non-overtime work, in date order, into hours the salary covers and hours beyond them. */
  private markCovered(
    salary: Salary,
    slices: readonly ClassifiedSlice[],
    workweek: WorkweekConfig,
  ): SalariedSlice[] {
    const left = new Map<string, number>();
    return [...slices]
      .sort((a, b) => a.startUtcMillis - b.startUtcMillis)
      .flatMap((slice): SalariedSlice[] => {
        const isWork = slice.category !== 'PTO' && slice.category !== 'HOLIDAY_UNWORKED';
        if (!isWork || salary.isExempt) return [{ ...slice, coveredBySalary: true }];
        if (slice.category !== 'REGULAR') return [{ ...slice, coveredBySalary: false }];
        const available =
          left.get(slice.workweekKey) ?? this.coveredMinutes(salary, slice.workweekKey, workweek);
        const covered = Math.min(available, slice.minutes);
        left.set(slice.workweekKey, available - covered);
        const splitAt = slice.startUtcMillis + covered * 60_000;
        return [
          { ...slice, minutes: covered, endUtcMillis: splitAt, coveredBySalary: true },
          { ...slice, minutes: slice.minutes - covered, startUtcMillis: splitAt, coveredBySalary: false },
        ].filter((s) => s.minutes > 0);
      });
  }

  private assertHourlyMinimumWage(
    salary: Salary,
    timecard: Timecard,
    policy: PolicyConfig,
    slices: readonly ClassifiedSlice[],
  ): void {
    const intervals = new Map(timecard.intervals.map((i) => [i.id, i]));
    for (const slice of slices) {
      if (slice.category === 'PTO' || slice.category === 'HOLIDAY_UNWORKED') continue;
      if (timecard.carryInIntervalIds.has(slice.sourceIntervalId)) continue;
      const minimum = applicableMinimumWage(policy, intervals.get(slice.sourceIntervalId), slice.localDate);
      if (minimum && salary.hourlyMinorExact.lt(minimum.hourlyMinor)) {
        throw new DomainValidationError(
          `The salary comes to $${salary.hourlyMinorExact.div(100).toFixed(4)}/hr for ${salary.weeklyMinutes / 60}h a week, below the ${minimum.place} minimum wage of $${dollars(minimum.hourlyMinor)}/hr on ${slice.localDate} [${minimum.ruleId}]`,
        );
      }
    }
  }

  private assertExemptSalary(
    salary: Salary,
    policy: PolicyConfig,
    rule: ExemptSalaryRule,
    auditEntries: Omit<AuditEntry, 'sequence'>[],
  ): void {
    const schedule =
      salary.exemption === 'COMPUTER' ? (rule.computerSchedule ?? rule.schedule) : rule.schedule;
    const dates = salary.employedWorkdays();
    const minimums = dates.map((d) => minimumOn(schedule, d)).filter((m) => m !== undefined);
    const unconfirmed = dates.filter(
      (d) => minimumOn(schedule, d) === undefined || (rule.ratesKnownThrough !== undefined && d > rule.ratesKnownThrough),
    );
    if (unconfirmed.length > 0) {
      auditEntries.push({
        ruleId: `${rule.ruleId}_UNCONFIRMED`,
        category: 'POLICY_DECISION',
        explanation: `The ${policy.jurisdiction.id} minimum salary for exempt employees is not loaded for ${unconfirmed[0]} to ${unconfirmed.at(-1)}. Check it by hand.`,
        metadata: { dates: unconfirmed },
      });
    }
    if (minimums.length === 0) return;

    // Where a new minimum starts within the pay period, each workday counts at its own.
    const weekly = minimums.reduce((sum, m) => sum.add(m), new Decimal(0)).div(minimums.length);
    const required = this.round(weekly.mul(52).div(salary.periodsPerYear), policy);
    if (required.gt(salary.periodAmount.minorUnits)) {
      throw new DomainValidationError(
        `A salary of $${dollars(salary.weeklyMinorExact)} a week is below the ${policy.jurisdiction.id} exempt salary minimum of $${dollars(weekly)} a week for ${salary.exemption}. Raise it, or pay the employee overtime with exemption NONE [${rule.ruleId}]`,
      );
    }
    auditEntries.push({
      ruleId: rule.ruleId,
      category: 'POLICY_DECISION',
      explanation: `The salary of $${dollars(salary.weeklyMinorExact)} a week meets the ${policy.jurisdiction.id} exempt salary minimum of $${dollars(weekly)} a week.`,
      metadata: {
        weeklySalaryMinorExact: salary.weeklyMinorExact.toString(),
        weeklyMinimumMinorExact: weekly.toString(),
      },
    });
  }

  /** 29 CFR 541.602(b): only full days, and only for some reasons. */
  private assertAllowedDeductions(salary: Salary, timecard: Timecard, policy: PolicyConfig): void {
    const workedDates = new Set(
      timecard.intervals.filter((i) => i.kind === 'WORKED').map(startDateOf),
    );
    const weekOf = (date: string): string => keyOfDate(date, policy.workweek);
    const workedWeeks = new Set([...workedDates].map(weekOf));
    const noWorkDates = new Set(
      salary.unpaidAbsences.filter((a) => a.reason === 'NO_WORK_ALL_WEEK').map((a) => a.date),
    );
    const fail = (message: string): never => {
      throw new DomainValidationError(`An exempt salary ${message} [${EXEMPT_DEDUCTION_RULE_ID}]`);
    };

    for (const { date, minutes, reason } of salary.unpaidAbsences) {
      if (date < salary.periodStart || reason === 'FAMILY_MEDICAL_LEAVE') continue;
      if (reason === 'DISCIPLINARY_SUSPENSION' && NO_SUSPENSION_DEDUCTION.has(policy.jurisdiction.id)) {
        fail(`cannot be reduced for a disciplinary suspension in ${policy.jurisdiction.id}`);
      }
      if (minutes !== undefined && salary.dayMinutes.gt(minutes)) {
        fail(`can be reduced for ${reason} only by a full day, not ${minutes / 60}h on ${date}`);
      }
      if (reason === 'NO_WORK_ALL_WEEK') {
        const week = weekOf(date);
        const partial = salary.employedWorkdays().some((d) => weekOf(d) === week && !noWorkDates.has(d));
        if (workedWeeks.has(week) || partial) {
          fail(`can be reduced for NO_WORK_ALL_WEEK only for a whole workweek without work, and workweek ${week} is not one`);
        }
      } else if (workedDates.has(date)) {
        fail(`cannot be reduced for ${reason} on ${date}, when the employee worked`);
      }
    }
  }

  private assertCoversMinimumWage(
    salary: Salary,
    timecard: Timecard,
    policy: PolicyConfig,
    rule: ExemptSalaryRule,
    slices: readonly ClassifiedSlice[],
  ): void {
    const intervals = new Map(timecard.intervals.map((i) => [i.id, i]));
    const weeks = new Map<string, { minutes: number; required: Decimal }>();
    for (const slice of slices) {
      if (slice.category === 'PTO' || slice.category === 'HOLIDAY_UNWORKED') continue;
      const minimum = applicableMinimumWage(policy, intervals.get(slice.sourceIntervalId), slice.localDate);
      const week = weeks.get(slice.workweekKey) ?? { minutes: 0, required: new Decimal(0) };
      week.minutes += slice.minutes;
      week.required = week.required.add(new Decimal(minimum?.hourlyMinor ?? 0).mul(slice.minutes).div(60));
      weeks.set(slice.workweekKey, week);
    }
    for (const [workweekKey, { minutes, required }] of weeks) {
      const paid = salary.weeklyMinorExact
        .mul(this.coveredMinutes(salary, workweekKey, policy.workweek))
        .div(salary.weeklyMinutes);
      if (paid.lt(required)) {
        throw new DomainValidationError(
          `The salary pays $${dollars(paid)} for workweek ${workweekKey}, below minimum wage for all ${minutes / 60}h worked ($${dollars(required)}), which ${policy.jurisdiction.id} requires of an exempt salary [${rule.ruleId}]`,
        );
      }
    }
  }

  private round(minor: Decimal, policy: PolicyConfig): Decimal {
    return minor.toDecimalPlaces(
      0,
      policy.roundingMode === 'HALF_EVEN' ? Decimal.ROUND_HALF_EVEN : Decimal.ROUND_HALF_UP,
    );
  }
}
