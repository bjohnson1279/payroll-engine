import { Decimal } from 'decimal.js';
import type { Timecard } from '../entities/Timecard.js';
import type { AuditEntry } from '../value-objects/AuditEntry.js';
import { Money } from '../value-objects/Money.js';
import type { PolicyConfig } from '../value-objects/PolicyConfig.js';
import type { ClassifiedSlice } from './OvertimeClassifier.js';

export interface HolidayCreditAdjustment {
  readonly workweekKey: string;
  readonly localDate: string;
  readonly minutes: number;
  readonly multiplier: string;
  readonly creditAmountMinor: number;
  readonly ruleId: string;
  readonly explanation: string;
}

export interface HolidayResolutionResult {
  readonly slices: readonly ClassifiedSlice[];
  readonly creditAdjustments: readonly HolidayCreditAdjustment[];
  readonly auditEntries: readonly Omit<AuditEntry, 'sequence'>[];
  /**
   * Set when worked-holiday premium is creditable against overtime (OFFSET_WEEKLY_OT mode
   * with a premium of at least 1.5x): the overtime categories it may offset.
   */
  readonly creditableCategories?: ReadonlySet<string>;
  /**
   * Creditable worked-holiday premium left over in each workweek after offsetting that
   * week's overtime premium (minor units). Only weeks with some left over are listed.
   */
  readonly unusedCreditMinorByWeek: ReadonlyMap<string, number>;
}

/** Overtime categories a creditable worked-holiday premium may offset under this policy. */
export function creditableOvertimeCategories(policy: PolicyConfig): ReadonlySet<string> | undefined {
  const { holiday } = policy;
  if (holiday.creditMode !== 'OFFSET_WEEKLY_OT') return undefined;
  if (new Decimal(holiday.workedHolidayMultiplier).lt('1.5')) return undefined;
  const categories = new Set<string>(['OVERTIME_WEEKLY']);
  if (holiday.creditAgainstDailyOvertime) {
    categories.add('OVERTIME_DAILY');
    categories.add('DOUBLE_TIME_DAILY');
  }
  if (holiday.creditAgainstSeventhDayOvertime) {
    categories.add('OVERTIME_7TH_DAY');
    categories.add('DOUBLE_TIME_7TH_DAY');
  }
  return categories;
}

export class HolidayCreditResolver {
  private computeWorkweekRegularRateMinor(
    weekSlices: readonly ClassifiedSlice[],
    defaultRateMinor: number,
    includeUnworkedHolidayInRegularRate: boolean,
  ): { regularRateMinorDecimal: Decimal; usesBlendedRate: boolean } {
    let workedMinutes = 0;
    let workedStraightTimeMinor = new Decimal(0);
    let unworkedHolidayMinutes = 0;
    let unworkedHolidayMinor = new Decimal(0);
    const distinctRates = new Set<number>();

    for (const slice of weekSlices) {
      const rateMinor = slice.hourlyRateMinor ?? defaultRateMinor;
      if (slice.category === 'HOLIDAY_UNWORKED') {
        unworkedHolidayMinutes += slice.minutes;
        unworkedHolidayMinor = unworkedHolidayMinor.add(
          new Decimal(rateMinor).mul(slice.minutes).div(60),
        );
      } else if (slice.category !== 'PTO') {
        workedMinutes += slice.minutes;
        workedStraightTimeMinor = workedStraightTimeMinor.add(
          new Decimal(rateMinor).mul(slice.minutes).div(60),
        );
        distinctRates.add(rateMinor);
      }
    }

    const hasMultiRate = distinctRates.size > 1;
    const includesUnworkedHol =
      includeUnworkedHolidayInRegularRate && unworkedHolidayMinutes > 0;
    const usesBlendedRate = (hasMultiRate || includesUnworkedHol) && workedMinutes > 0;

    if (usesBlendedRate) {
      const numerator = includesUnworkedHol
        ? workedStraightTimeMinor.add(unworkedHolidayMinor)
        : workedStraightTimeMinor;
      const workedHours = new Decimal(workedMinutes).div(60);
      return {
        regularRateMinorDecimal: numerator.div(workedHours),
        usesBlendedRate: true,
      };
    }

    const singleRate = distinctRates.size === 1 ? [...distinctRates][0]! : defaultRateMinor;
    return {
      regularRateMinorDecimal: new Decimal(singleRate),
      usesBlendedRate: false,
    };
  }

  resolve(
    slices: readonly ClassifiedSlice[],
    timecard: Timecard,
    policy: PolicyConfig,
  ): HolidayResolutionResult {
    const { holiday, roundingMode, currency } = policy;
    const workedHolidayMultDec = new Decimal(holiday.workedHolidayMultiplier);
    const rounding =
      roundingMode === 'HALF_EVEN' ? Decimal.ROUND_HALF_EVEN : Decimal.ROUND_HALF_UP;
    const auditEntries: Omit<AuditEntry, 'sequence'>[] = [];
    const creditAdjustments: HolidayCreditAdjustment[] = [];
    const unusedCreditMinorByWeek = new Map<string, number>();

    // Determine which OT categories are eligible for credit offset under OFFSET_WEEKLY_OT
    const creditableCategories = new Set<string>(['OVERTIME_WEEKLY']);
    if (holiday.creditAgainstDailyOvertime) {
      creditableCategories.add('OVERTIME_DAILY');
      creditableCategories.add('DOUBLE_TIME_DAILY');
    }
    if (holiday.creditAgainstSeventhDayOvertime) {
      creditableCategories.add('OVERTIME_7TH_DAY');
      creditableCategories.add('DOUBLE_TIME_7TH_DAY');
    }
    const holidayPremiumCreditable = workedHolidayMultDec.gte('1.5');

    // 1. Upgrade qualifying worked slices on holiday dates to HOLIDAY_WORKED
    const resolvedSlices: ClassifiedSlice[] = slices.map((slice) => {
      if (!slice.isHolidayDate) return slice;
      if (slice.category === 'HOLIDAY_UNWORKED' || slice.category === 'PTO') return slice;

      if (slice.category === 'REGULAR') {
        return {
          ...slice,
          category: 'HOLIDAY_WORKED',
          multiplier: holiday.workedHolidayMultiplier,
          ruleId: 'HOLIDAY_WORKED_PREMIUM',
        };
      }

      // If daily/7th-day OT slice has a lower multiplier than workedHolidayMultiplier in NON_PYRAMIDING mode,
      // pay the higher worked holiday rate so employee receives the highest applicable premium without stacking.
      if (
        holiday.creditMode === 'NON_PYRAMIDING' &&
        workedHolidayMultDec.gt(new Decimal(slice.multiplier))
      ) {
        return {
          ...slice,
          category: 'HOLIDAY_WORKED',
          multiplier: holiday.workedHolidayMultiplier,
          ruleId: 'HOLIDAY_WORKED_PREMIUM',
        };
      }

      if (holiday.creditMode === 'NON_PYRAMIDING') return slice;

      // Holiday hours that were classified as overtime (e.g. worked after hour 40) must not
      // lose the holiday premium, so the result does not depend on where in the week the
      // holiday falls.
      const otMultDec = new Decimal(slice.multiplier);
      const holidayExtra = workedHolidayMultDec.minus(1);
      if (holidayExtra.lte(0)) return slice;

      if (
        holiday.creditMode === 'OFFSET_WEEKLY_OT' &&
        holidayPremiumCreditable &&
        creditableCategories.has(slice.category)
      ) {
        // Creditable premium covers the overtime premium on these same hours: pay the higher.
        if (workedHolidayMultDec.lte(otMultDec)) return slice;
        return {
          ...slice,
          category: 'HOLIDAY_WORKED',
          multiplier: holiday.workedHolidayMultiplier,
          ruleId: 'HOLIDAY_WORKED_PREMIUM_ABSORBS_OT',
          absorbedOvertimeMultiplier: slice.multiplier,
        };
      }

      // STACK mode, or a premium/category that is not creditable: pay both premiums.
      return {
        ...slice,
        category: 'HOLIDAY_WORKED',
        multiplier: otMultDec.add(holidayExtra).toString(),
        ruleId: 'HOLIDAY_WORKED_PREMIUM_STACKED_OT',
        stackedOvertimeMultiplier: slice.multiplier,
      };
    });

    // 2. Group by workweek for credit / stacking resolution
    const workweeks = new Set<string>();
    for (const s of resolvedSlices) {
      workweeks.add(s.workweekKey);
    }

    for (const workweekKey of [...workweeks].sort()) {
      const weekSlices = resolvedSlices.filter((s) => s.workweekKey === workweekKey);
      const holidayWorkedSlices = weekSlices.filter((s) => s.category === 'HOLIDAY_WORKED');
      const eligibleOtSlices = weekSlices.filter((s) => creditableCategories.has(s.category));

      if (holidayWorkedSlices.length === 0) continue;

      if (holiday.creditMode === 'NON_PYRAMIDING') {
        auditEntries.push({
          ruleId: 'HOLIDAY_NON_PYRAMIDING',
          category: 'POLICY_DECISION',
          workweekKey,
          explanation: `Holiday worked hours paid at ${holiday.workedHolidayMultiplier}x excluded from weekly overtime pyramiding under NON_PYRAMIDING mode.`,
        });
        continue;
      }

      if (holiday.creditMode === 'STACK') {
        if (eligibleOtSlices.length > 0) {
          auditEntries.push({
            ruleId: 'HOLIDAY_STACK_POLICY',
            category: 'POLICY_DECISION',
            workweekKey,
            explanation: `Worked holiday premium (${holiday.workedHolidayMultiplier}x) stacked with weekly overtime without credit offset under STACK mode.`,
          });
        }
        continue;
      }

      // OFFSET_WEEKLY_OT mode (FLSA §7(e)(6) / §7(h) style credit)
      if (holiday.creditMode !== 'OFFSET_WEEKLY_OT') continue;
      if (!holidayPremiumCreditable) {
        if (eligibleOtSlices.length > 0) {
          auditEntries.push({
            ruleId: 'FLSA_7E6_7H_INELIGIBLE_PREMIUM',
            category: 'POLICY_DECISION',
            workweekKey,
            explanation: `Worked holiday multiplier (${holiday.workedHolidayMultiplier}x) is below 1.5x and not creditable toward overtime.`,
          });
        }
        continue;
      }

      // Creditable extra premium from worked holiday hours: (multiplier - 1.0) * sliceRate * hours
      let availableHolidayExtraExact = new Decimal(0);
      for (const hs of holidayWorkedSlices) {
        // Holiday premium only (excluding any stacked OT premium), less the part already
        // used to satisfy the overtime premium on the same hours.
        const extraMult = hs.absorbedOvertimeMultiplier
          ? new Decimal(hs.multiplier).minus(hs.absorbedOvertimeMultiplier)
          : workedHolidayMultDec.minus(1);
        if (extraMult.gt(0)) {
          const sliceRateMinor = hs.hourlyRateMinor ?? timecard.hourlyRate.minorUnits;
          availableHolidayExtraExact = availableHolidayExtraExact.add(
            new Decimal(sliceRateMinor).mul(hs.minutes).mul(extraMult).div(60),
          );
        }
      }
      const availableHolidayExtraMinor = availableHolidayExtraExact
        .toDecimalPlaces(0, rounding)
        .toNumber();

      let creditMinor = 0;
      if (eligibleOtSlices.length > 0) {
        const { regularRateMinorDecimal, usesBlendedRate } =
          this.computeWorkweekRegularRateMinor(
            weekSlices,
            timecard.hourlyRate.minorUnits,
            holiday.unworkedHolidayIncludedInRegularRate,
          );

        // Eligible OT extra premium owed, at the workweek weighted-average regular rate when blended
        let eligibleOtExtraExact = new Decimal(0);
        let totalEligibleOtMinutes = 0;
        for (const ot of eligibleOtSlices) {
          const otExtraMult = new Decimal(ot.multiplier).minus(1);
          if (otExtraMult.gt(0)) {
            const effectiveRateDec = usesBlendedRate
              ? regularRateMinorDecimal
              : new Decimal(ot.hourlyRateMinor ?? timecard.hourlyRate.minorUnits);
            eligibleOtExtraExact = eligibleOtExtraExact.add(
              effectiveRateDec.mul(ot.minutes).mul(otExtraMult).div(60),
            );
          }
          totalEligibleOtMinutes += ot.minutes;
        }
        const eligibleOtExtraMinor = eligibleOtExtraExact
          .toDecimalPlaces(0, rounding)
          .toNumber();

        // Cap credit at eligible OT extra premium so total pay never drops below straight-time for actual hours worked
        creditMinor = Math.min(availableHolidayExtraMinor, eligibleOtExtraMinor);
        if (creditMinor > 0) {
          const lastOtSlice = eligibleOtSlices[eligibleOtSlices.length - 1]!;
          const targetLabels = [...new Set(eligibleOtSlices.map((s) => s.category))]
            .sort()
            .join(', ');
          const explanation = `Credited $${Money.fromMinorUnits(creditMinor, currency).toDecimalString()} of worked holiday premium (${holiday.workedHolidayMultiplier}x) against ${targetLabels} premium${usesBlendedRate ? ` (using weighted regular rate $${regularRateMinorDecimal.div(100).toFixed(4)}/hr)` : ''} (FLSA §7(e)(6)/§7(h) style).`;
          creditAdjustments.push({
            workweekKey,
            localDate: lastOtSlice.localDate,
            minutes: totalEligibleOtMinutes,
            multiplier: holiday.workedHolidayMultiplier,
            creditAmountMinor: -creditMinor,
            ruleId: 'FLSA_7E6_7H_HOLIDAY_CREDIT_OFFSET',
            explanation,
          });
        }
      }

      const unused = availableHolidayExtraMinor - creditMinor;
      if (unused > 0) unusedCreditMinorByWeek.set(workweekKey, unused);
    }

    return {
      slices: resolvedSlices,
      creditAdjustments,
      auditEntries,
      creditableCategories: creditableOvertimeCategories(policy),
      unusedCreditMinorByWeek,
    };
  }
}
