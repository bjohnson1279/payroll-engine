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
export const PERCENT_OF_EARNINGS_BONUS_RULE_ID = 'FLSA_778_210_PERCENT_OF_TOTAL_EARNINGS';
export const BONUS_PREMIUM_RULE_ID = 'CA_FERRA_BONUS_IN_PREMIUM_RATE';
export const BONUS_HOLIDAY_CREDIT_RULE_ID = 'FLSA_7H2_HOLIDAY_CREDIT_VS_BONUS_OVERTIME';

/** One pay line the bonus produces, before rounding. */
export interface BonusPayItem {
  readonly bonusId: string;
  readonly category: Extract<
    PayCategory,
    | 'NONDISCRETIONARY_BONUS'
    | 'BONUS_OVERTIME_TRUE_UP'
    | 'BONUS_PREMIUM_TRUE_UP'
    | 'HOLIDAY_CREDIT_OFFSET'
  >;
  readonly workweekKey: string;
  readonly localDate: string;
  readonly minutes: number;
  /** Bonus amount, or the per-hour regular-rate increase the bonus adds (exact, minor units). */
  readonly rateMinorExact: Decimal;
  readonly multiplier: string;
  /** Negative for a HOLIDAY_CREDIT_OFFSET. */
  readonly amountMinorExact: Decimal;
  readonly ruleId: string;
  /** True when the workweek lies before this pay run (a retroactive true-up). */
  readonly isPriorWorkweek: boolean;
  /** HOLIDAY_CREDIT_OFFSET and BONUS_PREMIUM_TRUE_UP: the audit explanation. */
  readonly explanation?: string;
}

export interface BonusOvertimeResult {
  readonly items: readonly BonusPayItem[];
  readonly auditEntries: readonly Omit<AuditEntry, 'sequence'>[];
  /**
   * This pay run's workweeks, with totalEarningsMinor and unusedHolidayCreditMinor brought up
   * to date for the bonus lines paid in them.
   */
  readonly workweekHours: readonly WorkweekHours[];
  /**
   * Prior workweeks this pay run changed: a true-up adds overtime pay to totalEarningsMinor and
   * a holiday credit uses up unusedHolidayCreditMinor. Store these in place of the old records.
   */
  readonly revisedPriorWorkweeks: readonly WorkweekHours[];
}

/** Running state of one workweek while bonuses are applied to it. */
interface WeekState {
  readonly week: WorkweekHours;
  readonly isPrior: boolean;
  earningsMinor: number | undefined;
  unusedCreditMinor: number | undefined;
  premiumPayMinor: number | undefined;
  changed: boolean;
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

/**
 * True when a worked-holiday premium may be credited against this slice's overtime: the
 * slice is in a creditable overtime category, or it is holiday time whose premium already
 * covers (absorbs) overtime of such a category. Stacked holiday overtime is never creditable.
 */
function isCreditableOvertime(slice: ClassifiedSlice, creditable: ReadonlySet<string>): boolean {
  if (slice.absorbedOvertimeMultiplier !== undefined) return true;
  if (slice.stackedOvertimeMultiplier !== undefined) return false;
  return creditable.has(slice.category);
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
 *
 * Under OFFSET_WEEKLY_OT, worked-holiday premium left unused in a week is credited against
 * the true-up on that week's creditable overtime (FLSA §7(h)(2), 29 CFR §778.202(c)).
 *
 * A PERCENT_OF_TOTAL_EARNINGS bonus is computed from each week's straight-time and overtime
 * earnings and owes no true-up (29 CFR §778.210). It is applied after the other bonuses, so
 * their true-ups count in its base.
 */
export class BonusOvertimeCalculator {
  /**
   * Worked and overtime minutes per workweek, from classified slices (carry-in included).
   * With `creditableCategories` (OFFSET_WEEKLY_OT mode), each overtime group also says how
   * many of its minutes a worked-holiday premium may be credited against.
   */
  static summarizeWorkweekHours(
    slices: readonly ClassifiedSlice[],
    creditableCategories?: ReadonlySet<string>,
  ): WorkweekHours[] {
    const weeks = new Map<
      string,
      { worked: number; ot: Map<string, { minutes: number; creditable: number }> }
    >();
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
        const group = w.ot.get(key) ?? { minutes: 0, creditable: 0 };
        group.minutes += slice.minutes;
        if (creditableCategories && isCreditableOvertime(slice, creditableCategories)) {
          group.creditable += slice.minutes;
        }
        w.ot.set(key, group);
      }
    }
    return [...weeks.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([workweekKey, w]) => ({
        workweekKey,
        workedMinutes: w.worked,
        overtime: [...w.ot.entries()]
          .sort(([a], [b]) => new Decimal(a).cmp(new Decimal(b)))
          .map(([multiplier, g]) =>
            creditableCategories
              ? { multiplier, minutes: g.minutes, creditableMinutes: g.creditable }
              : { multiplier, minutes: g.minutes },
          ),
      }));
  }

  /**
   * @param currentWeeks this pay run's weeks, with totalEarningsMinor (before bonuses) and,
   *   when holiday credit applies, creditableMinutes and unusedHolidayCreditMinor.
   * @param holidayCreditApplies whether worked-holiday premium is creditable against overtime
   *   under this policy (OFFSET_WEEKLY_OT with a premium of at least 1.5x).
   */
  calculate(
    timecard: Timecard,
    policy: PolicyConfig,
    currentWeeks: readonly WorkweekHours[],
    holidayCreditApplies = false,
  ): BonusOvertimeResult {
    const items: BonusPayItem[] = [];
    const auditEntries: Omit<AuditEntry, 'sequence'>[] = [];

    const states = new Map<string, WeekState>();
    for (const week of currentWeeks) {
      states.set(week.workweekKey, {
        week,
        isPrior: false,
        premiumPayMinor: week.premiumPayMinor,
        earningsMinor: week.totalEarningsMinor,
        unusedCreditMinor: week.unusedHolidayCreditMinor,
        changed: false,
      });
    }
    for (const week of timecard.priorWorkweeks) {
      if (states.has(week.workweekKey)) {
        throw new DomainValidationError(
          `priorWorkweeks lists workweek ${week.workweekKey}, which this pay run already has hours in. ` +
            'Put earlier hours of a shared workweek in priorPeriodEntries instead.',
        );
      }
      states.set(week.workweekKey, {
        week,
        isPrior: true,
        premiumPayMinor: week.premiumPayMinor,
        earningsMinor: week.totalEarningsMinor,
        unusedCreditMinor: week.unusedHolidayCreditMinor,
        changed: false,
      });
    }

    // Amount bonuses first, so their true-ups count as overtime pay in a percentage bonus's base.
    const ordered = [
      ...timecard.bonuses.filter((b) => b.bonusType !== 'PERCENT_OF_TOTAL_EARNINGS'),
      ...timecard.bonuses.filter((b) => b.bonusType === 'PERCENT_OF_TOTAL_EARNINGS'),
    ];
    for (const bonus of ordered) {
      if (bonus.amount && bonus.amount.currency !== policy.currency) {
        throw new DomainValidationError(
          `Bonus "${bonus.id}" is in ${bonus.amount.currency}, but the pay run is in ${policy.currency}`,
        );
      }
      const weeks = this.weeksOf(bonus, states);
      if (bonus.bonusType === 'PERCENT_OF_TOTAL_EARNINGS') {
        this.calculatePercentBonus(bonus, policy, weeks, items, auditEntries);
      } else {
        this.calculateAmountBonus(bonus, policy, weeks, holidayCreditApplies, items, auditEntries);
      }
    }

    const finalWeek = (s: WeekState): WorkweekHours => ({
      ...s.week,
      ...(s.earningsMinor !== undefined ? { totalEarningsMinor: s.earningsMinor } : {}),
      ...(s.unusedCreditMinor !== undefined ? { unusedHolidayCreditMinor: s.unusedCreditMinor } : {}),
      ...(s.premiumPayMinor !== undefined ? { premiumPayMinor: s.premiumPayMinor } : {}),
    });
    const all = [...states.values()].sort((a, b) => a.week.workweekKey.localeCompare(b.week.workweekKey));
    return {
      items,
      auditEntries,
      workweekHours: all.filter((s) => !s.isPrior).map(finalWeek),
      revisedPriorWorkweeks: all.filter((s) => s.isPrior && s.changed).map(finalWeek),
    };
  }

  private weeksOf(bonus: NondiscretionaryBonus, states: ReadonlyMap<string, WeekState>): WeekState[] {
    return [...bonus.earnedWorkweekKeys].sort().map((key) => {
      const state = states.get(key);
      if (!state) {
        throw new DomainValidationError(
          `Bonus "${bonus.id}" was earned in workweek ${key}, but this pay run has no hours for it. ` +
            'Supply that week in priorWorkweeks (use workedMinutes 0 if no hours were worked).',
        );
      }
      return state;
    });
  }

  private roundMinor(policy: PolicyConfig, exact: Decimal): number {
    const rounding =
      policy.roundingMode === 'HALF_EVEN' ? Decimal.ROUND_HALF_EVEN : Decimal.ROUND_HALF_UP;
    return exact.toDecimalPlaces(0, rounding).toNumber();
  }

  private calculatePercentBonus(
    bonus: NondiscretionaryBonus,
    policy: PolicyConfig,
    weeks: readonly WeekState[],
    items: BonusPayItem[],
    auditEntries: Omit<AuditEntry, 'sequence'>[],
  ): void {
    const fraction = new Decimal(bonus.percentOfEarnings!).div(100);
    let totalExact = new Decimal(0);
    for (const state of weeks) {
      const key = state.week.workweekKey;
      if (state.earningsMinor === undefined) {
        throw new DomainValidationError(
          `Bonus "${bonus.id}" is a percentage of total earnings, but prior workweek ${key} has no totalEarningsMinor. ` +
            'Pass back that week as the pay run that covered it returned it in workweekHours.',
        );
      }
      const weekExact = new Decimal(state.earningsMinor).mul(fraction);
      totalExact = totalExact.add(weekExact);
      auditEntries.push({
        ruleId: PERCENT_OF_EARNINGS_BONUS_RULE_ID,
        category: 'POLICY_DECISION',
        workweekKey: key,
        explanation: `Bonus "${bonus.id}": ${bonus.percentOfEarnings}% of $${dollars(new Decimal(state.earningsMinor))} straight-time and overtime earnings in ${state.isPrior ? 'prior workweek' : 'workweek'} ${key} = $${dollars(weekExact)}. The base includes overtime pay, so the bonus already pays its own overtime (29 CFR 778.210); no true-up is owed.`,
        metadata: {
          bonusId: bonus.id,
          bonusType: bonus.bonusType,
          percentOfEarnings: bonus.percentOfEarnings!,
          earningsMinor: state.earningsMinor,
          bonusMinorExact: weekExact.toString(),
          isPriorWorkweek: state.isPrior,
        },
      });
    }
    items.push({
      bonusId: bonus.id,
      category: 'NONDISCRETIONARY_BONUS',
      workweekKey: weeks[weeks.length - 1]!.week.workweekKey,
      localDate: bonus.paidOn,
      minutes: 0,
      rateMinorExact: totalExact,
      multiplier: '1',
      amountMinorExact: totalExact,
      ruleId: PERCENT_OF_EARNINGS_BONUS_RULE_ID,
      isPriorWorkweek: false,
    });
    for (const state of weeks) {
      const minutes = state.week.premiumPayMinutes ?? 0;
      if (minutes === 0) continue;
      // The percentage raises the regular rate, and so each premium hour, by that percentage.
      const amountExact = new Decimal(state.premiumPayMinor ?? 0).mul(fraction);
      this.truePremiumPay(bonus, policy, state, amountExact.mul(60).div(minutes), items);
    }
  }

  /**
   * Meal, rest and reporting-time premiums are paid at the regular rate, which includes
   * nondiscretionary bonuses (Ferra v. Loews, Cal. 2021). They are not overtime earnings, so
   * totalEarningsMinor does not change.
   */
  private truePremiumPay(
    bonus: NondiscretionaryBonus,
    policy: PolicyConfig,
    state: WeekState,
    rateIncrease: Decimal,
    items: BonusPayItem[],
  ): void {
    const minutes = state.week.premiumPayMinutes ?? 0;
    if (minutes === 0) return;
    const amountExact = rateIncrease.mul(minutes).div(60);
    const { workweekKey } = state.week;
    items.push({
      bonusId: bonus.id,
      category: 'BONUS_PREMIUM_TRUE_UP',
      workweekKey,
      localDate: bonus.paidOn,
      minutes,
      rateMinorExact: rateIncrease,
      multiplier: '1',
      amountMinorExact: amountExact,
      ruleId: BONUS_PREMIUM_RULE_ID,
      isPriorWorkweek: state.isPrior,
      explanation: `BONUS_PREMIUM_TRUE_UP "${bonus.id}"${state.isPrior ? ' (prior workweek)' : ''}: ${minutes / 60}h of meal, rest and reporting-time premiums in workweek ${workweekKey} x bonus regular-rate increase $${dollars(rateIncrease)}/hr = $${dollars(amountExact)}`,
    });
    state.premiumPayMinor = (state.premiumPayMinor ?? 0) + this.roundMinor(policy, amountExact);
    state.changed = true;
  }

  private calculateAmountBonus(
    bonus: NondiscretionaryBonus,
    policy: PolicyConfig,
    weeks: readonly WeekState[],
    holidayCreditApplies: boolean,
    items: BonusPayItem[],
    auditEntries: Omit<AuditEntry, 'sequence'>[],
  ): void {
    const amountMinor = new Decimal(bonus.amount!.minorUnits);
    const allocation = bonus.allocation ?? 'EQUAL_PER_WEEK';
    const totalWorkedMinutes = weeks.reduce((s, w) => s + w.week.workedMinutes, 0);
    if (allocation === 'EQUAL_PER_HOUR' && totalWorkedMinutes === 0) {
      throw new DomainValidationError(
        `Bonus "${bonus.id}" is allocated per hour, but no hours were worked in its workweeks`,
      );
    }

    items.push({
      bonusId: bonus.id,
      category: 'NONDISCRETIONARY_BONUS',
      workweekKey: weeks[weeks.length - 1]!.week.workweekKey,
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

    for (const state of weeks) {
      const { week, isPrior } = state;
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
        const amountExact = rateIncrease.mul(ot.minutes).div(60).mul(factor);
        items.push({
          bonusId: bonus.id,
          category: 'BONUS_OVERTIME_TRUE_UP',
          workweekKey: week.workweekKey,
          localDate: bonus.paidOn,
          minutes: ot.minutes,
          rateMinorExact: rateIncrease,
          multiplier: factor.toString(),
          amountMinorExact: amountExact,
          ruleId,
          isPriorWorkweek: isPrior,
        });
        // The true-up is overtime pay: it belongs in the week's earnings.
        if (state.earningsMinor !== undefined) {
          state.earningsMinor += this.roundMinor(policy, amountExact);
        }
        state.changed = true;
      }

      this.truePremiumPay(bonus, policy, state, rateIncrease, items);

      if (holidayCreditApplies) {
        this.creditHolidayPremium(bonus, policy, state, rateIncrease, useFullMultiplier, ruleId, items, auditEntries);
      }
    }
  }

  /**
   * Offsets the true-up on a week's creditable overtime with worked-holiday premium that week
   * left unused (FLSA §7(h)(2), 29 CFR §778.202(c)). Capped at both the unused premium and the
   * true-up on creditable hours, rounded down, so overtime owed is never under-paid.
   */
  private creditHolidayPremium(
    bonus: NondiscretionaryBonus,
    policy: PolicyConfig,
    state: WeekState,
    rateIncrease: Decimal,
    useFullMultiplier: boolean,
    trueUpRuleId: string,
    items: BonusPayItem[],
    auditEntries: Omit<AuditEntry, 'sequence'>[],
  ): void {
    const { week } = state;
    const unused = state.unusedCreditMinor ?? 0;
    const creditableMinutes = week.overtime.reduce((s, o) => s + (o.creditableMinutes ?? 0), 0);
    if (unused <= 0 || creditableMinutes === 0 || rateIncrease.lte(0)) return;

    if (useFullMultiplier) {
      auditEntries.push({
        ruleId: BONUS_HOLIDAY_CREDIT_RULE_ID,
        category: 'POLICY_DECISION',
        workweekKey: week.workweekKey,
        explanation: `Bonus "${bonus.id}": $${dollars(new Decimal(unused))} of worked-holiday premium is unused in workweek ${week.workweekKey}, but it is not credited against the ${trueUpRuleId} true-up: holiday premium is credited only against overtime figured by the FLSA method (§7(h)(2)).`,
        metadata: { bonusId: bonus.id, unusedHolidayCreditMinor: unused },
      });
      return;
    }

    let creditableExact = new Decimal(0);
    for (const ot of week.overtime) {
      const minutes = ot.creditableMinutes ?? 0;
      if (minutes === 0) continue;
      creditableExact = creditableExact.add(
        rateIncrease.mul(minutes).div(60).mul(new Decimal(ot.multiplier).minus(1)),
      );
    }
    const credit = Math.min(unused, creditableExact.floor().toNumber());
    if (credit <= 0) return;

    state.unusedCreditMinor = unused - credit;
    state.changed = true;
    const multiplier = policy.holiday.workedHolidayMultiplier;
    items.push({
      bonusId: bonus.id,
      category: 'HOLIDAY_CREDIT_OFFSET',
      workweekKey: week.workweekKey,
      localDate: bonus.paidOn,
      minutes: creditableMinutes,
      rateMinorExact: rateIncrease,
      multiplier,
      amountMinorExact: new Decimal(-credit),
      ruleId: BONUS_HOLIDAY_CREDIT_RULE_ID,
      isPriorWorkweek: state.isPrior,
      explanation: `Credited $${dollars(new Decimal(credit))} of unused worked-holiday premium (${multiplier}x) in ${state.isPrior ? 'prior workweek' : 'workweek'} ${week.workweekKey} against bonus "${bonus.id}" overtime true-up on ${creditableMinutes / 60}h creditable overtime ($${dollars(creditableExact)} owed); $${dollars(new Decimal(unused - credit))} of the premium remains unused (FLSA §7(h)(2), 29 CFR 778.202(c)).`,
    });
  }

  private factorFor(ot: WorkweekOvertimeHours, fullMultiplier: boolean): Decimal {
    const mult = new Decimal(ot.multiplier);
    return fullMultiplier ? mult : mult.minus(1);
  }
}
