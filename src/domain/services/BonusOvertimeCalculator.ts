import { Decimal } from 'decimal.js';
import type { Timecard } from '../entities/Timecard.js';
import { DomainValidationError, type PayCategory } from '../types.js';
import type { AuditEntry } from '../value-objects/AuditEntry.js';
import {
  overtimeMinutesOf,
  type NondiscretionaryBonus,
  type WorkweekHours,
  type WorkweekOvertimeHours,
} from '../value-objects/Bonus.js';
import type { PolicyConfig } from '../value-objects/PolicyConfig.js';
import type { ClassifiedSlice } from './OvertimeClassifier.js';

const OT_CATEGORIES: ReadonlySet<string> = new Set([
  'OVERTIME_DAILY',
  'DOUBLE_TIME_DAILY',
  'OVERTIME_WEEKLY',
  'OVERTIME_7TH_DAY',
  'DOUBLE_TIME_7TH_DAY',
]);

export const FLSA_BONUS_RULE_ID = 'FLSA_778_209_BONUS_REGULAR_RATE';
export const BONUS_PAYMENT_RULE_ID = 'NONDISCRETIONARY_BONUS_PAYMENT';

/** One pay line the bonus produces, before rounding. */
export interface BonusPayItem {
  readonly bonusId: string;
  readonly category: Extract<PayCategory, 'NONDISCRETIONARY_BONUS' | 'BONUS_OVERTIME_TRUE_UP'>;
  readonly workweekKey: string;
  readonly localDate: string;
  readonly minutes: number;
  /** Bonus amount, or the per-hour regular-rate increase the bonus adds (exact, minor units). */
  readonly rateMinorExact: Decimal;
  readonly multiplier: string;
  readonly amountMinorExact: Decimal;
  readonly ruleId: string;
  /** True when the workweek lies before this pay run (a retroactive true-up). */
  readonly isPriorWorkweek: boolean;
}

export interface BonusOvertimeResult {
  readonly items: readonly BonusPayItem[];
  readonly auditEntries: readonly Omit<AuditEntry, 'sequence'>[];
}

/** Overtime multiplier a worked slice was paid at, or undefined for straight time. */
function overtimeMultiplierOf(slice: ClassifiedSlice): string | undefined {
  const mult =
    slice.stackedOvertimeMultiplier ??
    slice.absorbedOvertimeMultiplier ??
    (OT_CATEGORIES.has(slice.category) ? slice.multiplier : undefined);
  if (mult === undefined || new Decimal(mult).lte(1)) return undefined;
  return mult;
}

function dollars(minorExact: Decimal): string {
  return minorExact.div(100).toFixed(4);
}

/**
 * Includes nondiscretionary bonuses in the FLSA regular rate (29 CFR §778.209-.210) and
 * computes the extra overtime they create, both in this pay run's workweeks and, as a
 * true-up, in earlier workweeks the bonus was earned over.
 *
 * The bonus's share of the regular rate is priced separately from the hourly regular rate:
 * since overtime premium is linear in the regular rate, (straight-time + bonus) / hours
 * splits exactly into the existing hourly regular rate plus bonus / hours.
 */
export class BonusOvertimeCalculator {
  /** Worked and overtime minutes per workweek, from classified slices (carry-in included). */
  static summarizeWorkweekHours(slices: readonly ClassifiedSlice[]): WorkweekHours[] {
    const weeks = new Map<string, { worked: number; ot: Map<string, number> }>();
    for (const slice of slices) {
      if (slice.category === 'HOLIDAY_UNWORKED' || slice.category === 'PTO') continue;
      let w = weeks.get(slice.workweekKey);
      if (!w) {
        w = { worked: 0, ot: new Map() };
        weeks.set(slice.workweekKey, w);
      }
      w.worked += slice.minutes;
      const mult = overtimeMultiplierOf(slice);
      if (mult !== undefined) {
        const key = new Decimal(mult).toString();
        w.ot.set(key, (w.ot.get(key) ?? 0) + slice.minutes);
      }
    }
    return [...weeks.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([workweekKey, w]) => ({
        workweekKey,
        workedMinutes: w.worked,
        overtime: [...w.ot.entries()]
          .sort(([a], [b]) => new Decimal(a).cmp(new Decimal(b)))
          .map(([multiplier, minutes]) => ({ multiplier, minutes })),
      }));
  }

  calculate(
    timecard: Timecard,
    policy: PolicyConfig,
    currentWeeks: readonly WorkweekHours[],
  ): BonusOvertimeResult {
    const items: BonusPayItem[] = [];
    const auditEntries: Omit<AuditEntry, 'sequence'>[] = [];
    if (timecard.bonuses.length === 0) return { items, auditEntries };

    const current = new Map(currentWeeks.map((w) => [w.workweekKey, w]));
    const prior = new Map(timecard.priorWorkweeks.map((w) => [w.workweekKey, w]));
    for (const key of prior.keys()) {
      if (current.has(key)) {
        throw new DomainValidationError(
          `priorWorkweeks lists workweek ${key}, which this pay run already has hours in. ` +
            'Put earlier hours of a shared workweek in priorPeriodEntries instead.',
        );
      }
    }

    for (const bonus of timecard.bonuses) {
      if (bonus.amount.currency !== policy.currency) {
        throw new DomainValidationError(
          `Bonus "${bonus.id}" is in ${bonus.amount.currency}, but the pay run is in ${policy.currency}`,
        );
      }
      this.calculateBonus(bonus, policy, current, prior, items, auditEntries);
    }
    return { items, auditEntries };
  }

  private calculateBonus(
    bonus: NondiscretionaryBonus,
    policy: PolicyConfig,
    current: ReadonlyMap<string, WorkweekHours>,
    prior: ReadonlyMap<string, WorkweekHours>,
    items: BonusPayItem[],
    auditEntries: Omit<AuditEntry, 'sequence'>[],
  ): void {
    const weekKeys = [...bonus.earnedWorkweekKeys].sort();
    const weeks = weekKeys.map((key) => {
      const week = current.get(key) ?? prior.get(key);
      if (!week) {
        throw new DomainValidationError(
          `Bonus "${bonus.id}" was earned in workweek ${key}, but this pay run has no hours for it. ` +
            'Supply that week in priorWorkweeks (use workedMinutes 0 if no hours were worked).',
        );
      }
      return { week, isPrior: !current.has(key) };
    });

    const amountMinor = new Decimal(bonus.amount.minorUnits);
    const allocation = bonus.allocation ?? 'EQUAL_PER_WEEK';
    const totalWorkedMinutes = weeks.reduce((s, w) => s + w.week.workedMinutes, 0);
    if (allocation === 'EQUAL_PER_HOUR' && totalWorkedMinutes === 0) {
      throw new DomainValidationError(
        `Bonus "${bonus.id}" is allocated per hour, but no hours were worked in its workweeks`,
      );
    }

    const lastWeekKey = weekKeys[weekKeys.length - 1]!;
    items.push({
      bonusId: bonus.id,
      category: 'NONDISCRETIONARY_BONUS',
      workweekKey: lastWeekKey,
      localDate: bonus.paidOn,
      minutes: 0,
      rateMinorExact: amountMinor,
      multiplier: '1',
      amountMinorExact: amountMinor,
      ruleId: BONUS_PAYMENT_RULE_ID,
      isPriorWorkweek: false,
    });

    const flatSumRule =
      bonus.bonusType === 'FLAT_SUM' ? policy.jurisdiction.flatSumBonusOvertime : undefined;

    for (const { week, isPrior } of weeks) {
      const allocatedMinor =
        allocation === 'EQUAL_PER_WEEK'
          ? amountMinor.div(weeks.length)
          : amountMinor.mul(week.workedMinutes).div(totalWorkedMinutes);
      const overtimeMinutes = overtimeMinutesOf(week);
      const straightMinutes = week.workedMinutes - overtimeMinutes;

      // California flat-sum method needs straight-time hours to divide by; with none, fall
      // back to the FLSA method rather than divide by zero.
      const useFullMultiplier = flatSumRule !== undefined && straightMinutes > 0;
      const ruleId = useFullMultiplier ? flatSumRule.ruleId : FLSA_BONUS_RULE_ID;
      const divisorMinutes = useFullMultiplier ? straightMinutes : week.workedMinutes;
      const rateIncrease =
        divisorMinutes > 0 ? allocatedMinor.div(new Decimal(divisorMinutes).div(60)) : new Decimal(0);

      const when = isPrior ? 'prior workweek (true-up)' : 'workweek';
      const divisorText = useFullMultiplier
        ? `${straightMinutes / 60}h non-overtime`
        : `${week.workedMinutes / 60}h worked`;
      auditEntries.push({
        ruleId,
        category: 'POLICY_DECISION',
        workweekKey: week.workweekKey,
        explanation:
          divisorMinutes === 0
            ? `Bonus "${bonus.id}": $${dollars(allocatedMinor)} allocated (${allocation}) to ${when} ${week.workweekKey}; no hours worked, so no overtime is owed on it.`
            : `Bonus "${bonus.id}": $${dollars(allocatedMinor)} allocated (${allocation}) to ${when} ${week.workweekKey} / ${divisorText} raises the regular rate by $${dollars(rateIncrease)}/hr; ${overtimeMinutes / 60}h overtime owes ${useFullMultiplier ? 'the full overtime multiplier' : 'the overtime premium (multiplier - 1)'} on it.` +
              (flatSumRule !== undefined && !useFullMultiplier
                ? ` No non-overtime hours that week, so the FLSA method was used instead of ${flatSumRule.ruleId}.`
                : ''),
        metadata: {
          bonusId: bonus.id,
          bonusType: bonus.bonusType,
          allocation,
          allocatedMinorExact: allocatedMinor.toString(),
          divisorMinutes,
          regularRateIncreaseMinorExact: rateIncrease.toString(),
          isPriorWorkweek: isPrior,
        },
      });

      if (divisorMinutes === 0) continue;
      for (const ot of week.overtime) {
        if (ot.minutes === 0) continue;
        const factor = this.factorFor(ot, useFullMultiplier);
        items.push({
          bonusId: bonus.id,
          category: 'BONUS_OVERTIME_TRUE_UP',
          workweekKey: week.workweekKey,
          localDate: bonus.paidOn,
          minutes: ot.minutes,
          rateMinorExact: rateIncrease,
          multiplier: factor.toString(),
          amountMinorExact: rateIncrease.mul(ot.minutes).div(60).mul(factor),
          ruleId,
          isPriorWorkweek: isPrior,
        });
      }
    }
  }

  private factorFor(ot: WorkweekOvertimeHours, fullMultiplier: boolean): Decimal {
    const mult = new Decimal(ot.multiplier);
    return fullMultiplier ? mult : mult.minus(1);
  }
}
