import { Decimal } from 'decimal.js';
import { DateTime } from 'luxon';
import type { Timecard } from '../entities/Timecard.js';
import { DomainValidationError, type PayCategory } from '../types.js';
import type { AuditEntry } from '../value-objects/AuditEntry.js';
import type { MealPeriodRule, PolicyConfig } from '../value-objects/PolicyConfig.js';
import type { MealPeriodNumber, WorkdayFacts } from '../value-objects/WorkdayFacts.js';
import type { WorkInterval } from '../value-objects/WorkInterval.js';
import { applicableMinimumWage } from './minimumWage.js';
import { resolveWorkweekKey } from './WorkdaySegmenter.js';

/**
 * A worked entry that starts on the next date still belongs to the shift before it when the
 * gap is no longer than this (a meal taken around midnight).
 */
const SHIFT_BRIDGE_MINUTES = 60;
const PREMIUM_MINUTES = 60;
const MEAL_NUMBERS: readonly MealPeriodNumber[] = ['FIRST', 'SECOND'];

export interface ShiftPremiumItem {
  readonly category: Extract<
    PayCategory,
    'MEAL_PERIOD_PREMIUM' | 'REST_PERIOD_PREMIUM' | 'SPLIT_SHIFT_PREMIUM' | 'REPORTING_TIME_PAY'
  >;
  readonly workweekKey: string;
  readonly localDate: string;
  readonly minutes: number;
  readonly rateMinorExact: Decimal;
  readonly amountMinorExact: Decimal;
  readonly ruleId: string;
  readonly explanation: string;
  /** Paid at the regular rate of pay, so a later bonus for the week raises it. */
  readonly atRegularRate: boolean;
  /** Paid in the prior pay period: counted, but not paid again. */
  readonly isCarryIn: boolean;
}

export interface ShiftPremiumResult {
  readonly items: readonly ShiftPremiumItem[];
  readonly auditEntries: readonly Omit<AuditEntry, 'sequence'>[];
}

interface Workday {
  readonly date: string;
  readonly workweekKey: string;
  readonly worked: readonly WorkInterval[];
  readonly facts: WorkdayFacts | undefined;
  readonly isCarryIn: boolean;
}

const minutesOf = (intervals: readonly WorkInterval[]): number =>
  intervals.reduce((sum, i) => sum + i.durationMinutes(), 0);

const hours = (minutes: number): string => `${Number((minutes / 60).toFixed(2))}h`;
const dollars = (minorExact: Decimal): string => minorExact.div(100).toFixed(4);

/**
 * Break and shift premiums owed on top of wages for hours worked: missed meal and rest
 * periods, split shifts and reporting time pay. None of them are hours worked, so they do not
 * affect overtime or the regular rate.
 */
export class ShiftPremiumCalculator {
  calculate(
    timecard: Timecard,
    policy: PolicyConfig,
    regularRateOf: (workweekKey: string) => Decimal,
    outputMinorByDate: ReadonlyMap<string, number> = new Map(),
  ): ShiftPremiumResult {
    const rules = policy.jurisdiction.shiftPremiums;
    if (!rules) {
      if (timecard.workdays.length > 0) {
        throw new DomainValidationError(
          `workdays apply only where the jurisdiction has break or shift premiums; ${policy.jurisdiction.id} has none configured`,
        );
      }
      return { items: [], auditEntries: [] };
    }
    const items: ShiftPremiumItem[] = [];
    const auditEntries: Omit<AuditEntry, 'sequence'>[] = [];
    const workdays = this.groupWorkdays(timecard, policy);
    const outputWeeks = new Set(
      workdays.filter((d) => d.worked.some((i) => i.paidByOutput)).map((d) => d.workweekKey),
    );

    for (const day of workdays) {
      const note = (ruleId: string, explanation: string): void => {
        auditEntries.push({
          ruleId,
          category: 'POLICY_DECISION',
          workweekKey: day.workweekKey,
          localDate: day.date,
          explanation,
        });
      };
      const at = { workweekKey: day.workweekKey, localDate: day.date, isCarryIn: day.isCarryIn };
      const regularRate = regularRateOf(day.workweekKey);
      const hourAtRegularRate = {
        ...at,
        minutes: PREMIUM_MINUTES,
        rateMinorExact: regularRate,
        amountMinorExact: regularRate,
        atRegularRate: true,
      };

      if (rules.mealPeriod) {
        const rule = rules.mealPeriod;
        const missed = this.missedMeal(day.worked, day.facts, rule);
        if (missed && day.facts?.mealPeriod === 'PROVIDED') {
          note(rule.ruleId, `No meal period premium for ${day.date}: ${missed}, but the meal periods are stated as provided.`);
        } else if (missed) {
          // A shift that began in the prior period was paid there only if the miss already showed.
          const carriedIn = day.worked.filter((i) => timecard.carryInIntervalIds.has(i.id));
          const isCarryIn =
            day.isCarryIn && this.missedMeal(carriedIn, day.facts, rule) !== undefined;
          items.push({
            ...hourAtRegularRate,
            isCarryIn,
            category: 'MEAL_PERIOD_PREMIUM',
            ruleId: rule.ruleId,
            explanation: `${missed}; one hour at the regular rate $${dollars(regularRate)}/hr`,
          });
        } else if (day.facts?.waivedMealPeriods?.length && this.missedMeal(day.worked, undefined, rule)) {
          note(rule.ruleId, `No meal period premium for ${day.date}: waived by mutual consent (${day.facts.waivedMealPeriods.join(', ')}), ${hours(minutesOf(day.worked))} worked.`);
        }
      }

      if (rules.restPeriod && day.facts?.missedRestPeriod) {
        const { ruleId, minimumWorkedMinutes } = rules.restPeriod;
        const worked = minutesOf(day.worked);
        if (worked < minimumWorkedMinutes) {
          note(ruleId, `No rest period premium for ${day.date}: ${hours(worked)} worked, and no rest period is due under ${hours(minimumWorkedMinutes)}.`);
        } else {
          items.push({
            ...hourAtRegularRate,
            category: 'REST_PERIOD_PREMIUM',
            ruleId,
            explanation: `rest period not provided; one hour at the regular rate $${dollars(regularRate)}/hr`,
          });
        }
      }

      const secondIds = new Set(day.facts?.secondReportEntryIds ?? []);
      this.splitShift(day, timecard, policy, secondIds, outputMinorByDate, at, items, note);
      this.reportingTime(day, policy, secondIds, regularRate, outputWeeks.has(day.workweekKey), at, items, note);
    }
    return { items, auditEntries };
  }

  private groupWorkdays(timecard: Timecard, policy: PolicyConfig): Workday[] {
    const zone = policy.workweek.timezone;
    const groups = new Map<string, WorkInterval[]>();
    let date = '';
    let previous: WorkInterval | undefined;
    for (const interval of timecard.intervals) {
      if (interval.kind !== 'WORKED') continue;
      const startDate = interval.localStartDate(zone);
      const continues =
        previous !== undefined &&
        interval.startMillis() - previous.endMillis() <= SHIFT_BRIDGE_MINUTES * 60_000;
      if (startDate !== date && !continues) date = startDate;
      groups.set(date, [...(groups.get(date) ?? []), interval]);
      previous = interval;
    }

    const factsByDate = new Map(timecard.workdays.map((f) => [f.date, f]));
    for (const facts of timecard.workdays) {
      const entries = groups.get(facts.date) ?? [];
      for (const id of facts.secondReportEntryIds ?? []) {
        if (!entries.some((i) => i.id === id)) {
          throw new DomainValidationError(
            `workdays ${facts.date} secondReportEntryIds names "${id}", which is not a worked entry of that workday`,
          );
        }
      }
    }

    const dates = [...new Set([...groups.keys(), ...factsByDate.keys()])].sort();
    return dates.map((d) => {
      const worked = groups.get(d) ?? [];
      const facts = factsByDate.get(d);
      const first = worked[0];
      const startMillis =
        first?.startMillis() ?? DateTime.fromISO(`${d}T12:00:00`, { zone }).toMillis();
      return {
        date: d,
        workweekKey: resolveWorkweekKey(startMillis, policy.workweek),
        worked,
        facts,
        isCarryIn: first ? timecard.carryInIntervalIds.has(first.id) : facts?.isCarryIn === true,
      };
    });
  }

  /** Why a meal period premium is owed on these entries, or undefined if none is. */
  private missedMeal(
    worked: readonly WorkInterval[],
    facts: WorkdayFacts | undefined,
    rule: MealPeriodRule,
  ): string | undefined {
    const total = minutesOf(worked);
    // Hours worked before each off-duty gap long enough to be a meal period.
    const mealsAt: number[] = [];
    let workedSoFar = 0;
    worked.forEach((interval, i) => {
      const previous = worked[i - 1];
      if (
        previous &&
        interval.startMillis() - previous.endMillis() >= rule.minimumMealMinutes * 60_000
      ) {
        mealsAt.push(workedSoFar);
      }
      workedSoFar += interval.durationMinutes();
    });

    let firstWaived = false;
    for (const [i, period] of rule.periods.entries()) {
      if (total <= period.requiredAfterMinutes) continue;
      const name = MEAL_NUMBERS[i]!;
      const waived =
        facts?.waivedMealPeriods?.includes(name) === true &&
        total <= period.waivableUpToMinutes &&
        !firstWaived;
      if (waived) {
        firstWaived = true;
        continue;
      }
      const label = `${name.toLowerCase()} meal period`;
      if (facts?.mealPeriod === 'NOT_PROVIDED') return `${label} stated as not provided`;
      const mealAt = mealsAt[i];
      if (mealAt === undefined) {
        return `${hours(total)} worked with no ${label} of ${rule.minimumMealMinutes} minutes or more`;
      }
      if (mealAt > period.requiredAfterMinutes) {
        return `${label} began after ${hours(mealAt)} of work, later than ${hours(period.requiredAfterMinutes)}`;
      }
    }
    return undefined;
  }

  private splitShift(
    day: Workday,
    timecard: Timecard,
    policy: PolicyConfig,
    secondReportIds: ReadonlySet<string>,
    outputMinorByDate: ReadonlyMap<string, number>,
    at: Pick<ShiftPremiumItem, 'workweekKey' | 'localDate' | 'isCarryIn'>,
    items: ShiftPremiumItem[],
    note: (ruleId: string, explanation: string) => void,
  ): void {
    const rule = policy.jurisdiction.shiftPremiums?.splitShift;
    if (!rule) return;
    const paidLeave = timecard.intervals.filter((i) => i.kind !== 'WORKED');
    const isSplit = day.worked.some((interval, i) => {
      const previous = day.worked[i - 1];
      if (!previous || secondReportIds.has(interval.id)) return false;
      const from = previous.endMillis();
      const to = interval.startMillis();
      const paidMillis = paidLeave.reduce(
        (sum, l) => sum + Math.max(0, Math.min(to, l.endMillis()) - Math.max(from, l.startMillis())),
        0,
      );
      return to - from - paidMillis > rule.maxMealMinutes * 60_000;
    });
    if (!isSplit) return;
    if (day.facts?.splitShiftExempt) {
      note(rule.ruleId, `No split shift premium for ${day.date}: the unpaid gap is stated as exempt.`);
      return;
    }

    const premiumHour = this.dayMinimumWage(day, policy);
    if (premiumHour === undefined) {
      note(rule.ruleId, `Split shift on ${day.date}, but no minimum wage is configured, so the premium could not be figured. Check it by hand.`);
      return;
    }
    let floor = new Decimal(premiumHour);
    // Piece-rate and commission pay stands in for the hourly wages of hours paid by output.
    let paid = new Decimal(
      day.worked.some((i) => i.paidByOutput) ? (outputMinorByDate.get(day.date) ?? 0) : 0,
    );
    for (const interval of day.worked) {
      const rate = interval.hourlyRateMinor ?? timecard.hourlyRate.minorUnits;
      paid = paid.add(new Decimal(rate).mul(interval.durationMinutes()).div(60));
      for (const segment of interval.splitByLocalCalendarDay(policy.workweek.timezone)) {
        const minimum = applicableMinimumWage(policy, interval, segment.localDate)?.hourlyMinor ?? premiumHour;
        floor = floor.add(new Decimal(minimum).mul(segment.durationMinutes).div(60));
      }
    }
    const owed = floor.minus(paid);
    if (owed.lte(0)) {
      note(rule.ruleId, `Split shift on ${day.date}: straight-time wages of $${dollars(paid)} already cover minimum wage plus one hour ($${dollars(floor)}); no premium is owed.`);
      return;
    }
    items.push({
      ...at,
      category: 'SPLIT_SHIFT_PREMIUM',
      minutes: PREMIUM_MINUTES,
      rateMinorExact: new Decimal(premiumHour),
      amountMinorExact: owed,
      ruleId: rule.ruleId,
      explanation: `split shift; minimum wage for ${hours(minutesOf(day.worked))} plus one hour is $${dollars(floor)}, less $${dollars(paid)} straight-time wages`,
      atRegularRate: false,
    });
  }

  /** The highest minimum wage among the places worked that day, or the pay run's own if none was. */
  private dayMinimumWage(day: Workday, policy: PolicyConfig): number | undefined {
    const places = day.worked.length > 0 ? day.worked : [undefined];
    const rates = places
      .map((interval) => applicableMinimumWage(policy, interval, day.date)?.hourlyMinor)
      .filter((rate) => rate !== undefined);
    return rates.length > 0 ? Math.max(...rates) : undefined;
  }

  private reportingTime(
    day: Workday,
    policy: PolicyConfig,
    secondReportIds: ReadonlySet<string>,
    regularRate: Decimal,
    hasOutputPay: boolean,
    at: Pick<ShiftPremiumItem, 'workweekKey' | 'localDate' | 'isCarryIn'>,
    items: ShiftPremiumItem[],
    note: (ruleId: string, explanation: string) => void,
  ): void {
    const rule = policy.jurisdiction.shiftPremiums?.reportingTime;
    const facts = day.facts;
    if (!rule || !facts) return;
    if (facts.reportingTimeExempt) {
      note(rule.ruleId, `No reporting time pay for ${day.date}: stated as exempt.`);
      return;
    }
    // With hours paid by output, regularRate is only the hourly part: the rest of the regular rate
    // follows as EARNINGS_PREMIUM_TRUE_UP, so raising it to minimum wage here would pay twice.
    const rate = hasOutputPay
      ? regularRate
      : Decimal.max(regularRate, this.dayMinimumWage(day, policy) ?? 0);
    const owe = (minutes: number, reason: string): void => {
      if (minutes <= 0) return;
      items.push({
        ...at,
        category: 'REPORTING_TIME_PAY',
        minutes,
        rateMinorExact: rate,
        amountMinorExact: rate.mul(minutes).div(60),
        ruleId: rule.ruleId,
        explanation: `${reason}; ${hours(minutes)} at the regular rate $${dollars(rate)}/hr`,
        atRegularRate: true,
      });
    };

    if (facts.scheduledMinutes !== undefined) {
      const worked = minutesOf(day.worked.filter((i) => !secondReportIds.has(i.id)));
      const half = facts.scheduledMinutes / 2;
      if (worked < half) {
        const guaranteed = Math.min(rule.maximumMinutes, Math.max(rule.minimumMinutes, half));
        owe(
          guaranteed - worked,
          `reported for a ${hours(facts.scheduledMinutes)} shift and worked ${hours(worked)}, less than half; ${hours(guaranteed)} guaranteed`,
        );
      }
    }
    if (facts.secondReportEntryIds !== undefined) {
      const worked = minutesOf(day.worked.filter((i) => secondReportIds.has(i.id)));
      owe(
        rule.secondReportMinutes - worked,
        `reported a second time and worked ${hours(worked)}; ${hours(rule.secondReportMinutes)} guaranteed`,
      );
    }
  }
}
