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
import type { FlatSumBonusOvertimeRule, PolicyConfig } from '../value-objects/PolicyConfig.js';
import type { WeekEarnings } from './AdditionalEarningsCalculator.js';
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
export const EARNINGS_RULE_ID = 'FLSA_778_109_EARNINGS_REGULAR_RATE';
export const EARNINGS_PREMIUM_RULE_ID = 'CA_FERRA_EARNINGS_IN_PREMIUM_RATE';
export const BONUS_HOLIDAY_CREDIT_RULE_ID = 'FLSA_7H2_HOLIDAY_CREDIT_VS_BONUS_OVERTIME';

/** One pay line a bonus or additional earnings produce, before rounding. */
export interface BonusPayItem {
  /** Absent when the line comes from additional earnings. */
  readonly bonusId?: string;
  readonly category: Extract<
    PayCategory,
    | 'NONDISCRETIONARY_BONUS'
    | 'BONUS_OVERTIME_TRUE_UP'
    | 'BONUS_PREMIUM_TRUE_UP'
    | 'EARNINGS_OVERTIME_TRUE_UP'
    | 'EARNINGS_PREMIUM_TRUE_UP'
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
  /** The audit explanation, where the category alone does not give it. */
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

/** The part of a shared workweek that the prior pay period covered. */
export interface CarryInHours {
  readonly week: WorkweekHours;
  readonly premiumPayMinutes: number;
}

export interface AdditionalEarningsInput {
  readonly weeks: ReadonlyMap<string, WeekEarnings>;
  readonly carryIn: ReadonlyMap<string, CarryInHours>;
  /** Local date for the lines of each workweek; prior workweeks use the latest one. */
  readonly lineDates: ReadonlyMap<string, string>;
}

interface RateIncrease {
  readonly useFullMultiplier: boolean;
  readonly ruleId: string;
  readonly divisorMinutes: number;
  readonly rateIncrease: Decimal;
}

interface AlreadyPaid {
  readonly overtimeMinor: ReadonlyMap<string, number>;
  readonly premiumMinor: number;
}

/** What raised the regular rate: a bonus, or (without bonusId) the week's additional earnings. */
interface IncreaseSource {
  readonly label: string;
  readonly bonusId?: string;
  readonly paidOn: string;
  readonly alreadyPaid?: AlreadyPaid;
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
 * Additional earnings (shift differentials, commissions, piece rates, service charges, tip
 * credit) raise the regular rate the same way and are applied first, once per workweek.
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
    additional?: AdditionalEarningsInput,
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

    // Additional earnings are part of the week's ordinary pay, so they come before every bonus.
    if (additional) {
      const lastDate = [...additional.lineDates.values()].sort().at(-1);
      for (const [key, earnings] of [...additional.weeks].sort(([a], [b]) => a.localeCompare(b))) {
        const state = states.get(key);
        const paidOn = additional.lineDates.get(key) ?? lastDate;
        if (!state || paidOn === undefined) continue; // no hours that week: nothing to true up
        this.applyEarnings(
          earnings,
          policy,
          state,
          additional.carryIn.get(key),
          paidOn,
          holidayCreditApplies,
          items,
          auditEntries,
        );
      }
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
      const source = { label: `bonus "${bonus.id}"`, bonusId: bonus.id, paidOn: bonus.paidOn };
      this.truePremiumPay(source, policy, state, amountExact.mul(60).div(minutes), items);
    }
  }

  /**
   * Meal, rest and reporting-time premiums are paid at the regular rate, which includes
   * nondiscretionary bonuses (Ferra v. Loews, Cal. 2021). They are not overtime earnings, so
   * totalEarningsMinor does not change.
   */
  private truePremiumPay(
    source: IncreaseSource,
    policy: PolicyConfig,
    state: WeekState,
    rateIncrease: Decimal,
    items: BonusPayItem[],
  ): void {
    const minutes = state.week.premiumPayMinutes ?? 0;
    if (minutes === 0) return;
    const alreadyPaid = source.alreadyPaid?.premiumMinor ?? 0;
    const amountExact = Decimal.max(0, rateIncrease.mul(minutes).div(60).minus(alreadyPaid));
    const { workweekKey } = state.week;
    state.premiumPayMinor =
      (state.premiumPayMinor ?? 0) + this.roundMinor(policy, amountExact) + alreadyPaid;
    state.changed = true;
    if (alreadyPaid > 0 && amountExact.isZero()) return;
    const isBonus = source.bonusId !== undefined;
    const category = isBonus ? 'BONUS_PREMIUM_TRUE_UP' : 'EARNINGS_PREMIUM_TRUE_UP';
    items.push({
      bonusId: source.bonusId,
      category,
      workweekKey,
      localDate: source.paidOn,
      minutes,
      rateMinorExact: rateIncrease,
      multiplier: '1',
      amountMinorExact: amountExact,
      ruleId: isBonus ? BONUS_PREMIUM_RULE_ID : EARNINGS_PREMIUM_RULE_ID,
      isPriorWorkweek: state.isPrior,
      explanation: `${category}${isBonus ? ` "${source.bonusId}"` : ''}${state.isPrior ? ' (prior workweek)' : ''}: ${minutes / 60}h of meal, rest and reporting-time premiums in workweek ${workweekKey} x ${isBonus ? 'bonus' : 'additional-earnings'} regular-rate increase $${dollars(rateIncrease)}/hr${alreadyPaid > 0 ? ` less $${dollars(new Decimal(alreadyPaid))} paid in the prior pay period` : ''} = $${dollars(amountExact)}`,
    });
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
      const increase = this.rateIncreaseOf(week, allocatedMinor, flatSumRule);
      const { ruleId, useFullMultiplier, divisorMinutes, rateIncrease } = increase;
      const overtimeMinutes = overtimeMinutesOf(week);

      const when = isPrior ? 'prior workweek (true-up)' : 'workweek';
      const divisorText = useFullMultiplier
        ? `${divisorMinutes / 60}h non-overtime`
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

      this.applyRateIncrease(
        { label: `bonus "${bonus.id}"`, bonusId: bonus.id, paidOn: bonus.paidOn },
        policy,
        state,
        increase,
        holidayCreditApplies,
        items,
        auditEntries,
      );
    }
  }

  /** How far pay of `includedMinor` raises a workweek's regular rate, and by which method. */
  private rateIncreaseOf(
    week: WorkweekHours,
    includedMinor: Decimal,
    flatSumRule: FlatSumBonusOvertimeRule | undefined,
    variableRuleId = FLSA_BONUS_RULE_ID,
  ): RateIncrease {
    const straightMinutes = week.workedMinutes - overtimeMinutesOf(week);
    // California flat-sum method needs straight-time hours to divide by; with none, fall
    // back to the FLSA method rather than divide by zero.
    const useFullMultiplier = flatSumRule !== undefined && straightMinutes > 0;
    const divisorMinutes = useFullMultiplier ? straightMinutes : week.workedMinutes;
    return {
      useFullMultiplier,
      ruleId: useFullMultiplier ? flatSumRule.ruleId : variableRuleId,
      divisorMinutes,
      rateIncrease:
        divisorMinutes > 0 ? includedMinor.div(new Decimal(divisorMinutes).div(60)) : new Decimal(0),
    };
  }

  /**
   * Counts additional earnings in the week's regular rate, before any bonus. In a workweek
   * shared with the prior pay period, the overtime and premiums due for the whole week are
   * reduced by what that period already paid on the earnings it knew of, never below zero.
   */
  private applyEarnings(
    earnings: WeekEarnings,
    policy: PolicyConfig,
    state: WeekState,
    carryIn: CarryInHours | undefined,
    paidOn: string,
    holidayCreditApplies: boolean,
    items: BonusPayItem[],
    auditEntries: Omit<AuditEntry, 'sequence'>[],
  ): void {
    const { week } = state;
    if (state.earningsMinor !== undefined && !earnings.paidMinor.isZero()) {
      state.earningsMinor += earnings.paidMinor.toNumber();
      state.changed = true;
    }
    for (const kind of ['variable', 'flat'] as const) {
      const included = earnings.included[kind];
      if (included.isZero()) continue;
      const rule = kind === 'flat' ? policy.jurisdiction.flatSumBonusOvertime : undefined;
      const increase = this.rateIncreaseOf(week, included, rule, EARNINGS_RULE_ID);
      const { ruleId, useFullMultiplier, divisorMinutes, rateIncrease } = increase;
      const carried = earnings.carriedIn[kind];
      auditEntries.push({
        ruleId,
        category: 'POLICY_DECISION',
        workweekKey: week.workweekKey,
        explanation:
          divisorMinutes === 0
            ? `Additional earnings of $${dollars(included)} in workweek ${week.workweekKey}: no hours worked, so no overtime is owed on them.`
            : `Additional earnings of $${dollars(included)} (${kind === 'flat' ? 'fixed per shift' : 'varying with hours or output, and any tip credit'}) in ${state.isPrior ? 'prior workweek' : 'workweek'} ${week.workweekKey} / ${divisorMinutes / 60}h ${useFullMultiplier ? 'non-overtime' : 'worked'} raise the regular rate by $${dollars(rateIncrease)}/hr; ${overtimeMinutesOf(week) / 60}h overtime owes ${useFullMultiplier ? 'the full overtime multiplier' : 'the overtime premium (multiplier - 1)'} on it.` +
              (carried.isZero() ? '' : ` $${dollars(carried)} of them was counted in the prior pay period, whose payment is deducted.`),
        metadata: {
          includedMinorExact: included.toString(),
          carriedInMinorExact: carried.toString(),
          divisorMinutes,
          regularRateIncreaseMinorExact: rateIncrease.toString(),
          isPriorWorkweek: state.isPrior,
        },
      });
      this.applyRateIncrease(
        {
          label: 'additional earnings',
          paidOn,
          ...(carryIn && !carried.isZero()
            ? { alreadyPaid: this.alreadyPaid(carryIn, carried, policy, rule) }
            : {}),
        },
        policy,
        state,
        increase,
        holidayCreditApplies,
        items,
        auditEntries,
      );
    }
  }

  private alreadyPaid(
    carryIn: CarryInHours,
    carried: Decimal,
    policy: PolicyConfig,
    rule: FlatSumBonusOvertimeRule | undefined,
  ): AlreadyPaid {
    const { rateIncrease, useFullMultiplier } = this.rateIncreaseOf(carryIn.week, carried, rule);
    return {
      overtimeMinor: new Map(
        carryIn.week.overtime.map((ot) => [
          ot.multiplier,
          this.roundMinor(
            policy,
            rateIncrease.mul(ot.minutes).div(60).mul(this.factorFor(ot, useFullMultiplier)),
          ),
        ]),
      ),
      premiumMinor: this.roundMinor(policy, rateIncrease.mul(carryIn.premiumPayMinutes).div(60)),
    };
  }

  /** Pays the overtime, premium pay and holiday credit that a regular-rate increase causes. */
  private applyRateIncrease(
    source: IncreaseSource,
    policy: PolicyConfig,
    state: WeekState,
    increase: RateIncrease,
    holidayCreditApplies: boolean,
    items: BonusPayItem[],
    auditEntries: Omit<AuditEntry, 'sequence'>[],
  ): void {
    const { week } = state;
    const { useFullMultiplier, ruleId, divisorMinutes, rateIncrease } = increase;
    if (divisorMinutes === 0) return;
    let trueUpMinor = 0;
    let alreadyPaidMinor = 0;
    for (const ot of week.overtime) {
      if (ot.minutes === 0) continue;
      const factor = this.factorFor(ot, useFullMultiplier);
      const wholeExact = rateIncrease.mul(ot.minutes).div(60).mul(factor);
      const alreadyPaid = source.alreadyPaid?.overtimeMinor.get(ot.multiplier) ?? 0;
      const amountExact = Decimal.max(0, wholeExact.minus(alreadyPaid));
      alreadyPaidMinor += alreadyPaid;
      trueUpMinor += this.roundMinor(policy, amountExact);
      // The true-up is overtime pay: it belongs in the week's earnings.
      if (state.earningsMinor !== undefined) {
        state.earningsMinor += this.roundMinor(policy, amountExact) + alreadyPaid;
      }
      state.changed = true;
      if (alreadyPaid > 0 && amountExact.isZero()) continue;
      items.push({
        bonusId: source.bonusId,
        category: source.bonusId === undefined ? 'EARNINGS_OVERTIME_TRUE_UP' : 'BONUS_OVERTIME_TRUE_UP',
        workweekKey: week.workweekKey,
        localDate: source.paidOn,
        minutes: ot.minutes,
        rateMinorExact: rateIncrease,
        multiplier: factor.toString(),
        amountMinorExact: amountExact,
        ruleId,
        isPriorWorkweek: state.isPrior,
        ...(source.bonusId === undefined
          ? {
              explanation: `EARNINGS_OVERTIME_TRUE_UP${state.isPrior ? ' (prior workweek)' : ''}: ${ot.minutes / 60}h overtime in workweek ${week.workweekKey} x additional-earnings regular-rate increase $${dollars(rateIncrease)}/hr x ${factor.toString()}${alreadyPaid > 0 ? ` less $${dollars(new Decimal(alreadyPaid))} paid in the prior pay period` : ''} = $${dollars(amountExact)}`,
            }
          : {}),
      });
    }

    this.truePremiumPay(source, policy, state, rateIncrease, items);

    if (holidayCreditApplies) {
      // Premium the prior pay period may have credited against its own true-up is not used again.
      if (alreadyPaidMinor > 0 && state.unusedCreditMinor !== undefined) {
        state.unusedCreditMinor = Math.max(0, state.unusedCreditMinor - alreadyPaidMinor);
      }
      this.creditHolidayPremium(source, policy, state, increase, trueUpMinor, items, auditEntries);
    }
  }

  /**
   * Offsets the true-up on a week's creditable overtime with worked-holiday premium that week
   * left unused (FLSA §7(h)(2), 29 CFR §778.202(c)). Capped at both the unused premium and the
   * true-up on creditable hours, rounded down, so overtime owed is never under-paid.
   */
  private creditHolidayPremium(
    source: IncreaseSource,
    policy: PolicyConfig,
    state: WeekState,
    increase: RateIncrease,
    trueUpMinor: number,
    items: BonusPayItem[],
    auditEntries: Omit<AuditEntry, 'sequence'>[],
  ): void {
    const { week } = state;
    const { rateIncrease, useFullMultiplier, ruleId: trueUpRuleId } = increase;
    const unused = state.unusedCreditMinor ?? 0;
    const creditableMinutes = week.overtime.reduce((s, o) => s + (o.creditableMinutes ?? 0), 0);
    if (unused <= 0 || creditableMinutes === 0 || rateIncrease.lte(0)) return;

    if (useFullMultiplier) {
      auditEntries.push({
        ruleId: BONUS_HOLIDAY_CREDIT_RULE_ID,
        category: 'POLICY_DECISION',
        workweekKey: week.workweekKey,
        explanation: `${source.label.charAt(0).toUpperCase()}${source.label.slice(1)}: $${dollars(new Decimal(unused))} of worked-holiday premium is unused in workweek ${week.workweekKey}, but it is not credited against the ${trueUpRuleId} true-up: holiday premium is credited only against overtime figured by the FLSA method (§7(h)(2)).`,
        metadata: { ...(source.bonusId !== undefined ? { bonusId: source.bonusId } : {}), unusedHolidayCreditMinor: unused },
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
    const credit = Math.min(unused, creditableExact.floor().toNumber(), trueUpMinor);
    if (credit <= 0) return;

    state.unusedCreditMinor = unused - credit;
    state.changed = true;
    const multiplier = policy.holiday.workedHolidayMultiplier;
    items.push({
      bonusId: source.bonusId,
      category: 'HOLIDAY_CREDIT_OFFSET',
      workweekKey: week.workweekKey,
      localDate: source.paidOn,
      minutes: creditableMinutes,
      rateMinorExact: rateIncrease,
      multiplier,
      amountMinorExact: new Decimal(-credit),
      ruleId: BONUS_HOLIDAY_CREDIT_RULE_ID,
      isPriorWorkweek: state.isPrior,
      explanation: `Credited $${dollars(new Decimal(credit))} of unused worked-holiday premium (${multiplier}x) in ${state.isPrior ? 'prior workweek' : 'workweek'} ${week.workweekKey} against ${source.label} overtime true-up on ${creditableMinutes / 60}h creditable overtime ($${dollars(creditableExact)} owed); $${dollars(new Decimal(unused - credit))} of the premium remains unused (FLSA §7(h)(2), 29 CFR 778.202(c)).`,
    });
  }

  private factorFor(ot: WorkweekOvertimeHours, fullMultiplier: boolean): Decimal {
    const mult = new Decimal(ot.multiplier);
    return fullMultiplier ? mult : mult.minus(1);
  }
}
