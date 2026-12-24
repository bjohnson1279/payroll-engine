import { createHash } from 'node:crypto';
import { Decimal } from 'decimal.js';
import type {
  CategoryDelta,
  CategoryTotal,
  PayLedger,
  PayLedgerEntry,
  PayLine,
  PayStatement,
  PayStatementDiff,
  PolicyDecisionDiffEntry,
} from '../entities/PayStatement.js';
import type { Timecard } from '../entities/Timecard.js';
import type { AuditEntry } from '../value-objects/AuditEntry.js';
import { Money } from '../value-objects/Money.js';
import type { LocalWageRules, MinimumWageRule, PolicyConfig } from '../value-objects/PolicyConfig.js';
import { DomainValidationError } from '../types.js';
import { AdditionalEarningsCalculator } from './AdditionalEarningsCalculator.js';
import { BonusOvertimeCalculator, type CarryInHours } from './BonusOvertimeCalculator.js';
import { HolidayCreditResolver } from './HolidayCreditResolver.js';
import type { WorkweekHours } from '../value-objects/Bonus.js';
import { OvertimeClassifier } from './OvertimeClassifier.js';
import { applicableMinimumWage, localWageRulesFor, minimumWageOn } from './minimumWage.js';
import { SalaryCalculator, withoutHourlyRules, type SalariedSlice } from './SalaryCalculator.js';
import { ShiftPremiumCalculator } from './ShiftPremiumCalculator.js';

function formatHours(minutes: number): string {
  return new Decimal(minutes).div(60).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toString();
}

const OT_CATEGORIES = new Set([
  'OVERTIME_DAILY',
  'DOUBLE_TIME_DAILY',
  'OVERTIME_WEEKLY',
  'OVERTIME_7TH_DAY',
  'DOUBLE_TIME_7TH_DAY',
]);

interface WorkweekRegularRateInfo {
  readonly regularRateMinorDecimal: Decimal;
  readonly usesBlendedRegularRate: boolean;
  readonly totalWorkedMinutes: number;
  readonly includedUnworkedHolidayMinutes: number;
  /** Non-creditable (< 1.5x) worked-holiday premium included in the regular-rate numerator. */
  readonly includedHolidayPremiumMinor: Decimal;
}

export class PayrollEngine {
  constructor(
    private readonly overtimeClassifier: OvertimeClassifier = new OvertimeClassifier(),
    private readonly holidayCreditResolver: HolidayCreditResolver = new HolidayCreditResolver(),
    private readonly bonusOvertimeCalculator: BonusOvertimeCalculator = new BonusOvertimeCalculator(),
    private readonly shiftPremiumCalculator: ShiftPremiumCalculator = new ShiftPremiumCalculator(),
    private readonly additionalEarningsCalculator: AdditionalEarningsCalculator = new AdditionalEarningsCalculator(),
    private readonly salaryCalculator: SalaryCalculator = new SalaryCalculator(),
  ) {}

  private computeWorkweekRegularRates(
    slices: readonly {
      workweekKey: string;
      category: string;
      minutes: number;
      hourlyRateMinor?: number;
    }[],
    defaultRateMinor: number,
    includeUnworkedHolidayInRegularRate: boolean,
    workedHolidayMultiplier: string,
  ): Map<string, WorkweekRegularRateInfo> {
    // FLSA §7(e)(6)/(7): only premiums of at least 1.5x may be excluded from the regular rate.
    // A smaller worked-holiday premium is ordinary remuneration and must be included.
    const holidayPremiumMult = new Decimal(workedHolidayMultiplier).minus(1);
    const holidayPremiumIncluded = holidayPremiumMult.gt(0) && holidayPremiumMult.lt('0.5');

    const groups = new Map<
      string,
      {
        workedMinutes: number;
        workedStraightTimeMinor: Decimal;
        unworkedHolidayMinutes: number;
        unworkedHolidayMinor: Decimal;
        distinctRates: Set<number>;
        holidayPremiumMinor: Decimal;
      }
    >();

    for (const slice of slices) {
      let g = groups.get(slice.workweekKey);
      if (!g) {
        g = {
          workedMinutes: 0,
          workedStraightTimeMinor: new Decimal(0),
          unworkedHolidayMinutes: 0,
          unworkedHolidayMinor: new Decimal(0),
          distinctRates: new Set<number>(),
          holidayPremiumMinor: new Decimal(0),
        };
        groups.set(slice.workweekKey, g);
      }

      const rateMinor = slice.hourlyRateMinor ?? defaultRateMinor;
      if (slice.category === 'HOLIDAY_UNWORKED') {
        g.unworkedHolidayMinutes += slice.minutes;
        g.unworkedHolidayMinor = g.unworkedHolidayMinor.add(
          new Decimal(rateMinor).mul(slice.minutes).div(60),
        );
      } else if (slice.category !== 'PTO') {
        g.workedMinutes += slice.minutes;
        g.workedStraightTimeMinor = g.workedStraightTimeMinor.add(
          new Decimal(rateMinor).mul(slice.minutes).div(60),
        );
        g.distinctRates.add(rateMinor);
        if (slice.category === 'HOLIDAY_WORKED' && holidayPremiumIncluded) {
          g.holidayPremiumMinor = g.holidayPremiumMinor.add(
            new Decimal(rateMinor).mul(slice.minutes).mul(holidayPremiumMult).div(60),
          );
        }
      }
    }

    const result = new Map<string, WorkweekRegularRateInfo>();
    for (const [weekKey, g] of groups.entries()) {
      const hasMultiRate = g.distinctRates.size > 1;
      const includesUnworkedHol =
        includeUnworkedHolidayInRegularRate && g.unworkedHolidayMinutes > 0;
      const includesHolPremium = g.holidayPremiumMinor.gt(0);
      const usesBlendedRegularRate =
        (hasMultiRate || includesUnworkedHol || includesHolPremium) && g.workedMinutes > 0;

      if (usesBlendedRegularRate) {
        let numerator = includesUnworkedHol
          ? g.workedStraightTimeMinor.add(g.unworkedHolidayMinor)
          : g.workedStraightTimeMinor;
        numerator = numerator.add(g.holidayPremiumMinor);
        const workedHours = new Decimal(g.workedMinutes).div(60);
        result.set(weekKey, {
          regularRateMinorDecimal: numerator.div(workedHours),
          usesBlendedRegularRate: true,
          totalWorkedMinutes: g.workedMinutes,
          includedUnworkedHolidayMinutes: includesUnworkedHol ? g.unworkedHolidayMinutes : 0,
          includedHolidayPremiumMinor: g.holidayPremiumMinor,
        });
      } else {
        const singleRate =
          g.distinctRates.size === 1 ? [...g.distinctRates][0]! : defaultRateMinor;
        result.set(weekKey, {
          regularRateMinorDecimal: new Decimal(singleRate),
          usesBlendedRegularRate: false,
          totalWorkedMinutes: g.workedMinutes,
          includedUnworkedHolidayMinutes: 0,
          includedHolidayPremiumMinor: new Decimal(0),
        });
      }
    }

    return result;
  }

  /** Minimum hourly rate (minor units) in effect on a local date, or undefined if none yet. */
  static minimumWageOn(rule: MinimumWageRule, localDate: string): number | undefined {
    return minimumWageOn(rule, localDate);
  }

  /**
   * Rejects a payrun when any worked hour is paid below the jurisdiction or local minimum
   * wage, whichever is higher, in effect on that date. Checked per hour (not averaged across
   * the workweek), which is the stricter state-law standard. A tip credit counts toward it;
   * hours paid by output are checked per workweek by AdditionalEarningsCalculator.
   */
  private assertMinimumWage(
    slices: readonly {
      sourceIntervalId: string;
      localDate: string;
      category: string;
      hourlyRateMinor?: number;
    }[],
    timecard: Timecard,
    policy: PolicyConfig,
  ): void {
    const intervals = new Map(timecard.intervals.map((i) => [i.id, i]));
    for (const slice of slices) {
      if (slice.category === 'HOLIDAY_UNWORKED' || slice.category === 'PTO') continue;
      if (timecard.carryInIntervalIds.has(slice.sourceIntervalId)) continue;
      const interval = intervals.get(slice.sourceIntervalId);
      if (interval?.paidByOutput) continue;
      const minimum = applicableMinimumWage(policy, interval, slice.localDate);
      if (minimum === undefined) continue;
      const rate = slice.hourlyRateMinor ?? timecard.hourlyRate.minorUnits;
      const tipCredit = interval?.tipCreditMinor ?? 0;
      if (rate + tipCredit < minimum.hourlyMinor) {
        throw new DomainValidationError(
          `Entry "${slice.sourceIntervalId}" on ${slice.localDate} is paid $${(rate / 100).toFixed(2)}/hr${tipCredit > 0 ? ` plus $${(tipCredit / 100).toFixed(2)}/hr tip credit` : ''}, below the ${minimum.place} minimum wage of $${(minimum.hourlyMinor / 100).toFixed(2)}/hr [${minimum.ruleId}]`,
        );
      }
    }
  }

  /** One audit entry per city or county worked in, and a warning for dates outside its known rates. */
  private localityAuditEntries(
    slices: readonly { sourceIntervalId: string; localDate: string; category: string }[],
    timecard: Timecard,
    policy: PolicyConfig,
  ): Omit<AuditEntry, 'sequence'>[] {
    const intervals = new Map(timecard.intervals.map((i) => [i.id, i]));
    const datesByLocality = new Map<LocalWageRules, Set<string>>();
    for (const slice of slices) {
      if (slice.category === 'HOLIDAY_UNWORKED' || slice.category === 'PTO') continue;
      if (timecard.carryInIntervalIds.has(slice.sourceIntervalId)) continue;
      const local = localWageRulesFor(policy, intervals.get(slice.sourceIntervalId));
      if (!local) continue;
      const dates = datesByLocality.get(local) ?? new Set<string>();
      datesByLocality.set(local, dates.add(slice.localDate));
    }
    return [...datesByLocality]
      .sort(([a], [b]) => a.code.localeCompare(b.code))
      .flatMap(([local, dateSet]) => {
        const dates = [...dateSet].sort();
        const { ruleId, schedule } = local.minimumWage;
        const unconfirmed = dates.filter(
          (d) => d > local.ratesKnownThrough || minimumWageOn(local.minimumWage, d) === undefined,
        );
        const entries: Omit<AuditEntry, 'sequence'>[] = [
          {
            ruleId,
            category: 'POLICY_DECISION',
            explanation: `Work in ${local.name} is held to its local minimum wage where that is above the ${policy.jurisdiction.id} rate.`,
            metadata: { localityCode: local.code, dates },
          },
        ];
        if (unconfirmed.length > 0) {
          entries.push({
            ruleId: `${ruleId}_UNCONFIRMED`,
            category: 'POLICY_DECISION',
            explanation: `The ${local.name} minimum wage is only loaded for ${schedule[0]!.effectiveDate} to ${local.ratesKnownThrough}. Check the rate by hand for ${unconfirmed.join(', ')}.`,
            metadata: { localityCode: local.code, dates: unconfirmed },
          });
        }
        return entries;
      });
  }

  /**
   * The part of a slice's pay that is straight-time or overtime earnings for a
   * percentage-of-total-earnings bonus (29 CFR 778.210): pay excluded from the regular rate
   * is left out (PTO, unworked holiday pay unless included, and a worked-holiday premium of
   * 1.5x or more beyond any overtime it covers).
   */
  private regularRateEarningsOf(
    slice: {
      category: string;
      minutes: number;
      multiplier: string;
      stackedOvertimeMultiplier?: string;
      absorbedOvertimeMultiplier?: string;
    },
    rateMinor: number,
    payExact: Decimal,
    unworkedHolidayIncluded: boolean,
    excludedHolidayMultiplier: Decimal | undefined,
  ): Decimal {
    if (slice.category === 'PTO') return new Decimal(0);
    if (slice.category === 'HOLIDAY_UNWORKED') return unworkedHolidayIncluded ? payExact : new Decimal(0);
    if (slice.category !== 'HOLIDAY_WORKED' || excludedHolidayMultiplier === undefined) return payExact;
    // Holiday premium beyond straight time, less any overtime premium it stands in for.
    const coveredOvertime = slice.absorbedOvertimeMultiplier
      ? new Decimal(slice.absorbedOvertimeMultiplier)
      : new Decimal(1);
    const excludedMult = excludedHolidayMultiplier.minus(coveredOvertime);
    if (excludedMult.lte(0)) return payExact;
    return payExact.minus(new Decimal(rateMinor).mul(slice.minutes).mul(excludedMult).div(60));
  }

  calculate(timecard: Timecard, fullPolicy: PolicyConfig): PayStatement {
    const isExempt = timecard.salary?.isExempt === true;
    const policy = isExempt ? withoutHourlyRules(fullPolicy) : fullPolicy;
    const classification = this.overtimeClassifier.classify(timecard, policy);
    const salary =
      timecard.salary &&
      this.salaryCalculator.calculate(timecard.salary, timecard, fullPolicy, classification.slices);
    this.assertMinimumWage(classification.slices, timecard, policy);
    const holidayResolution = this.holidayCreditResolver.resolve(
      salary?.slices ?? classification.slices,
      timecard,
      policy,
    );

    const additional = this.additionalEarningsCalculator.calculate(
      timecard,
      policy,
      holidayResolution.slices,
      [...(salary?.earnedByWeek.keys() ?? [])],
    );

    const regularRatesByWeek = this.computeWorkweekRegularRates(
      holidayResolution.slices,
      timecard.hourlyRate.minorUnits,
      policy.holiday.unworkedHolidayIncludedInRegularRate,
      policy.holiday.workedHolidayMultiplier,
    );

    const lines: PayLine[] = [];
    const ledgerEntries: PayLedgerEntry[] = [];
    const rawAuditEntries: Omit<AuditEntry, 'sequence'>[] = [
      ...(salary?.auditEntries ?? []),
      ...classification.auditEntries,
      ...this.localityAuditEntries(
        classification.slices,
        timecard,
        fullPolicy.jurisdiction.exemptSalary?.mustCoverMinimumWage ? fullPolicy : policy,
      ),
      ...holidayResolution.auditEntries,
    ];

    for (const [workweekKey, rr] of [...regularRatesByWeek.entries()].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      if (rr.usesBlendedRegularRate) {
        const rrDollars = rr.regularRateMinorDecimal.div(100).toFixed(4);
        rawAuditEntries.push({
          ruleId: 'WEIGHTED_AVERAGE_REGULAR_RATE',
          category: 'POLICY_DECISION',
          workweekKey,
          explanation: `Computed FLSA weighted-average regular rate of $${rrDollars}/hr for workweek ${workweekKey} (${rr.totalWorkedMinutes / 60}h worked${rr.includedUnworkedHolidayMinutes > 0 ? `, including ${rr.includedUnworkedHolidayMinutes / 60}h unworked holiday pay` : ''}${rr.includedHolidayPremiumMinor.gt(0) ? `, including $${rr.includedHolidayPremiumMinor.div(100).toFixed(4)} non-creditable worked-holiday premium` : ''}).`,
          metadata: {
            regularRateMinorExact: rr.regularRateMinorDecimal.toString(),
            includedHolidayPremiumMinorExact: rr.includedHolidayPremiumMinor.toString(),
            totalWorkedMinutes: rr.totalWorkedMinutes,
            includedUnworkedHolidayMinutes: rr.includedUnworkedHolidayMinutes,
          },
        });
      }
    }

    let lineCounter = 0;
    let totalWorkedMinutes = 0;
    let totalUnworkedHolidayMinutes = 0;
    let totalPtoMinutes = 0;
    let totalCreditsAppliedMinor = 0;
    // Straight-time and overtime earnings per workweek (carry-in included): the base of a
    // percentage-of-total-earnings bonus.
    const earningsExactByWeek = new Map<string, Decimal>();
    // Of a salary: the value of the hours it covered, and of paid time off that is no earnings.
    const salariedWorkByWeek = new Map<string, Decimal>();
    const salariedTimeOffByWeek = new Map<string, Decimal>();
    const workedHolidayMult = new Decimal(policy.holiday.workedHolidayMultiplier);
    const holidayPremiumExcluded = workedHolidayMult.gte('1.5');

    // 1. Emit PayLines & PayLedgerEntries for classified slices
    for (const slice of holidayResolution.slices) {
      // Prior-period carry-in hours shape classification but were paid in their own period:
      // they are priced only to count in the workweek's earnings.
      const isCarryIn = timecard.carryInIntervalIds.has(slice.sourceIntervalId);
      const sliceRateMinor = slice.hourlyRateMinor ?? timecard.hourlyRate.minorUnits;
      const sliceBaseRate = Money.fromMinorUnits(sliceRateMinor, policy.currency);
      const weekRegularRate = regularRatesByWeek.get(slice.workweekKey);
      const coveredBySalary = (slice as Partial<SalariedSlice>).coveredBySalary === true;
      // The salary is the straight time of these hours, so only a holiday premium is left to pay.
      const multiplier = coveredBySalary
        ? Decimal.max(0, slice.category === 'HOLIDAY_WORKED' ? new Decimal(slice.multiplier).minus(1) : 0).toString()
        : slice.multiplier;

      let amount: Money;
      let exactMinorDecimal: string;

      const usesBlendedOtPricing =
        weekRegularRate?.usesBlendedRegularRate === true &&
        (OT_CATEGORIES.has(slice.category) || slice.stackedOvertimeMultiplier !== undefined);

      if (usesBlendedOtPricing && weekRegularRate) {
        // FLSA 29 CFR §778.115: straight-time at shift job rate + OT premium at weighted-average regular rate.
        // For a stacked holiday+OT slice, the holiday premium is priced at the job rate and only the
        // overtime premium at the weighted regular rate.
        const otMult = new Decimal(slice.stackedOvertimeMultiplier ?? slice.multiplier);
        const jobRateMult = new Decimal(slice.multiplier).minus(otMult).add(1);
        const baseExact = new Decimal(sliceRateMinor).mul(slice.minutes).mul(jobRateMult).div(60);
        const premiumMult = otMult.minus(1);
        const premiumExact = weekRegularRate.regularRateMinorDecimal
          .mul(slice.minutes)
          .mul(premiumMult)
          .div(60);
        const totalExact = baseExact.add(premiumExact);
        const rounding =
          policy.roundingMode === 'HALF_EVEN'
            ? Decimal.ROUND_HALF_EVEN
            : Decimal.ROUND_HALF_UP;
        const roundedMinor = totalExact.toDecimalPlaces(0, rounding).toNumber();
        amount = Money.fromMinorUnits(roundedMinor, policy.currency);
        exactMinorDecimal = totalExact.toString();
      } else {
        const payCalc = Money.calculatePay(
          sliceRateMinor,
          slice.minutes,
          multiplier,
          policy.roundingMode,
          policy.currency,
        );
        amount = payCalc.amount;
        exactMinorDecimal = payCalc.exactMinorDecimal;
      }

      const earningsExact = this.regularRateEarningsOf(
        slice,
        sliceRateMinor,
        new Decimal(exactMinorDecimal),
        policy.holiday.unworkedHolidayIncludedInRegularRate,
        holidayPremiumExcluded ? workedHolidayMult : undefined,
      );
      earningsExactByWeek.set(
        slice.workweekKey,
        (earningsExactByWeek.get(slice.workweekKey) ?? new Decimal(0)).add(earningsExact),
      );
      if (coveredBySalary) {
        const isTimeOff =
          slice.category === 'PTO' ||
          (slice.category === 'HOLIDAY_UNWORKED' && !policy.holiday.unworkedHolidayIncludedInRegularRate);
        const byWeek = isTimeOff ? salariedTimeOffByWeek : salariedWorkByWeek;
        const value = timecard.salary!.hourlyMinorExact.mul(slice.minutes).div(60);
        byWeek.set(slice.workweekKey, (byWeek.get(slice.workweekKey) ?? new Decimal(0)).add(value));
      }
      if (isCarryIn) continue;

      lineCounter += 1;
      const lineId = `line-${lineCounter}`;
      const line: PayLine = {
        id: lineId,
        category: slice.category,
        workweekKey: slice.workweekKey,
        localDate: slice.localDate,
        minutes: slice.minutes,
        baseRate: sliceBaseRate,
        multiplier,
        amount,
        ruleId: slice.ruleId,
      };
      lines.push(line);

      const hoursStr = formatHours(slice.minutes);
      ledgerEntries.push({
        entryId: `ledger-${lineCounter}`,
        payLineId: lineId,
        category: slice.category,
        workweekKey: slice.workweekKey,
        localDate: slice.localDate,
        minutes: slice.minutes,
        hours: hoursStr,
        baseRateMinor: sliceRateMinor,
        multiplier,
        amountMinor: amount.minorUnits,
        creditAppliedMinor: 0,
        ruleId: slice.ruleId,
      });

      if (slice.category === 'HOLIDAY_UNWORKED') {
        totalUnworkedHolidayMinutes += slice.minutes;
      } else if (slice.category === 'PTO') {
        totalPtoMinutes += slice.minutes;
      } else {
        totalWorkedMinutes += slice.minutes;
      }

      rawAuditEntries.push({
        ruleId: slice.ruleId,
        category: slice.category,
        payLineId: lineId,
        workweekKey: slice.workweekKey,
        localDate: slice.localDate,
        minutes: slice.minutes,
        hours: hoursStr,
        rateMinor: sliceRateMinor,
        multiplier,
        amountMinor: amount.minorUnits,
        creditAppliedMinor: 0,
        explanation: coveredBySalary
          ? `${slice.category}: ${hoursStr}h (${slice.minutes}m) on ${slice.localDate}, covered by the salary${amount.isZero() ? '' : `, plus a holiday premium of $${sliceBaseRate.toDecimalString()}/hr x ${multiplier} = $${amount.toDecimalString()}`} [${slice.ruleId}]`
          : usesBlendedOtPricing && weekRegularRate
            ? `${slice.category}: ${hoursStr}h (${slice.minutes}m) on ${slice.localDate} at job rate $${sliceBaseRate.toDecimalString()}/hr + weighted regular rate $${weekRegularRate.regularRateMinorDecimal.div(100).toFixed(4)}/hr premium (x${slice.multiplier}) = $${amount.toDecimalString()} [${slice.ruleId}]`
            : `${slice.category}: ${hoursStr}h (${slice.minutes}m) on ${slice.localDate} at $${sliceBaseRate.toDecimalString()}/hr x ${slice.multiplier} = $${amount.toDecimalString()} [${slice.ruleId}]`,
        metadata: {
          sourceIntervalId: slice.sourceIntervalId,
          exactMinorDecimal,
          roundingMode: policy.roundingMode,
          ...(weekRegularRate?.usesBlendedRegularRate
            ? { weightedRegularRateMinor: weekRegularRate.regularRateMinorDecimal.toString() }
            : {}),
        },
      });
    }

    // 2. Emit PayLines & PayLedgerEntries for holiday credit offsets
    for (const adj of holidayResolution.creditAdjustments) {
      lineCounter += 1;
      const lineId = `line-${lineCounter}`;
      const amount = Money.fromMinorUnits(adj.creditAmountMinor, policy.currency);
      const hoursStr = formatHours(adj.minutes);

      const line: PayLine = {
        id: lineId,
        category: 'HOLIDAY_CREDIT_OFFSET',
        workweekKey: adj.workweekKey,
        localDate: adj.localDate,
        minutes: adj.minutes,
        baseRate: timecard.hourlyRate,
        multiplier: adj.multiplier,
        amount,
        ruleId: adj.ruleId,
      };
      lines.push(line);

      totalCreditsAppliedMinor += adj.creditAmountMinor;

      ledgerEntries.push({
        entryId: `ledger-${lineCounter}`,
        payLineId: lineId,
        category: 'HOLIDAY_CREDIT_OFFSET',
        workweekKey: adj.workweekKey,
        localDate: adj.localDate,
        minutes: adj.minutes,
        hours: hoursStr,
        baseRateMinor: timecard.hourlyRate.minorUnits,
        multiplier: adj.multiplier,
        amountMinor: adj.creditAmountMinor,
        creditAppliedMinor: adj.creditAmountMinor,
        ruleId: adj.ruleId,
      });

      rawAuditEntries.push({
        ruleId: adj.ruleId,
        category: 'HOLIDAY_CREDIT_OFFSET',
        payLineId: lineId,
        workweekKey: adj.workweekKey,
        localDate: adj.localDate,
        minutes: adj.minutes,
        hours: hoursStr,
        rateMinor: timecard.hourlyRate.minorUnits,
        multiplier: adj.multiplier,
        amountMinor: adj.creditAmountMinor,
        creditAppliedMinor: adj.creditAmountMinor,
        explanation: adj.explanation,
      });
    }

    // 3. The salary and its deductions; shift differentials, commissions, piece rates, service charges and tips
    const rounding =
      policy.roundingMode === 'HALF_EVEN' ? Decimal.ROUND_HALF_EVEN : Decimal.ROUND_HALF_UP;
    rawAuditEntries.push(...additional.auditEntries);
    for (const item of [...(salary?.items ?? []), ...additional.items]) {
      lineCounter += 1;
      const lineId = `line-${lineCounter}`;
      const amount = Money.fromMinorUnits(
        item.amountMinorExact.toDecimalPlaces(0, rounding).toNumber(),
        policy.currency,
      );
      const shared = {
        category: item.category,
        workweekKey: item.workweekKey,
        localDate: item.localDate,
        minutes: item.minutes,
        multiplier: '1',
        ruleId: item.ruleId,
      };
      lines.push({
        ...shared,
        id: lineId,
        baseRate: Money.fromMinorUnits(item.rateMinor, policy.currency),
        amount,
      });
      const hours = formatHours(item.minutes);
      ledgerEntries.push({
        ...shared,
        entryId: `ledger-${lineCounter}`,
        payLineId: lineId,
        hours,
        baseRateMinor: item.rateMinor,
        amountMinor: amount.minorUnits,
        creditAppliedMinor: 0,
      });
      rawAuditEntries.push({
        ...shared,
        payLineId: lineId,
        hours,
        rateMinor: item.rateMinor,
        amountMinor: amount.minorUnits,
        creditAppliedMinor: 0,
        explanation: `${item.explanation} = $${amount.toDecimalString()} [${item.ruleId}]`,
        metadata: {
          ...('earningId' in item ? { earningId: item.earningId } : {}),
          exactMinorDecimal: item.amountMinorExact.toString(),
          roundingMode: policy.roundingMode,
        },
      });
    }

    // 4. Break and shift premiums (missed meal/rest periods, split shifts, reporting time).
    const shiftPremiums = this.shiftPremiumCalculator.calculate(
      timecard,
      policy,
      (key) =>
        regularRatesByWeek.get(key)?.regularRateMinorDecimal ??
        new Decimal(timecard.hourlyRate.minorUnits),
      additional.outputMinorByDate,
    );
    rawAuditEntries.push(...shiftPremiums.auditEntries);
    const premiumPayByWeek = new Map<string, { minutes: number; minor: number }>();
    const carryInPremiumMinutes = new Map<string, number>();
    for (const item of shiftPremiums.items) {
      const amount = Money.fromMinorUnits(
        item.amountMinorExact.toDecimalPlaces(0, rounding).toNumber(),
        policy.currency,
      );
      if (item.atRegularRate) {
        const week = premiumPayByWeek.get(item.workweekKey) ?? { minutes: 0, minor: 0 };
        week.minutes += item.minutes;
        week.minor += amount.minorUnits;
        premiumPayByWeek.set(item.workweekKey, week);
        if (item.isCarryIn) {
          carryInPremiumMinutes.set(
            item.workweekKey,
            (carryInPremiumMinutes.get(item.workweekKey) ?? 0) + item.minutes,
          );
        }
      }
      if (item.isCarryIn) continue;

      lineCounter += 1;
      const lineId = `line-${lineCounter}`;
      const baseRateMinor = item.rateMinorExact.toDecimalPlaces(0, rounding).toNumber();
      const shared = {
        category: item.category,
        workweekKey: item.workweekKey,
        localDate: item.localDate,
        minutes: item.minutes,
        multiplier: '1',
        ruleId: item.ruleId,
      };
      lines.push({
        ...shared,
        id: lineId,
        baseRate: Money.fromMinorUnits(baseRateMinor, policy.currency),
        amount,
      });
      const hoursStr = formatHours(item.minutes);
      ledgerEntries.push({
        ...shared,
        entryId: `ledger-${lineCounter}`,
        payLineId: lineId,
        hours: hoursStr,
        baseRateMinor,
        amountMinor: amount.minorUnits,
        creditAppliedMinor: 0,
      });
      rawAuditEntries.push({
        ...shared,
        payLineId: lineId,
        hours: hoursStr,
        rateMinor: baseRateMinor,
        amountMinor: amount.minorUnits,
        creditAppliedMinor: 0,
        explanation: `${item.category} on ${item.localDate}: ${item.explanation} = $${amount.toDecimalString()} [${item.ruleId}]`,
        metadata: {
          exactMinorDecimal: item.amountMinorExact.toString(),
          rateMinorExact: item.rateMinorExact.toString(),
          roundingMode: policy.roundingMode,
        },
      });
    }

    // 5. The overtime that additional earnings add, then nondiscretionary bonuses: the bonus
    //    itself, plus the overtime it adds to every workweek it was earned in (current weeks
    //    and, as a true-up, prior weeks).
    const creditable = holidayResolution.creditableCategories;
    const weeksWorked = BonusOvertimeCalculator.summarizeWorkweekHours(
      holidayResolution.slices,
      creditable,
    );
    // A salary pays for its workweeks with or without recorded hours, so all of them are reported.
    const workedKeys = new Set(weeksWorked.map((w) => w.workweekKey));
    for (const [key, earnedMinor] of salary?.earnedByWeek ?? []) {
      if (!workedKeys.has(key)) weeksWorked.push({ workweekKey: key, workedMinutes: 0, overtime: [] });
      const zero = new Decimal(0);
      const salaryEarnings = Decimal.max(
        salariedWorkByWeek.get(key) ?? zero,
        earnedMinor.minus(salariedTimeOffByWeek.get(key) ?? zero),
      );
      earningsExactByWeek.set(key, (earningsExactByWeek.get(key) ?? zero).add(salaryEarnings));
    }
    const currentWeeks: WorkweekHours[] = weeksWorked.map((w) => ({
      ...w,
      totalEarningsMinor: Math.max(
        0,
        (earningsExactByWeek.get(w.workweekKey) ?? new Decimal(0))
          .toDecimalPlaces(0, rounding)
          .toNumber(),
      ),
      ...(creditable
        ? { unusedHolidayCreditMinor: holidayResolution.unusedCreditMinorByWeek.get(w.workweekKey) ?? 0 }
        : {}),
      ...(premiumPayByWeek.has(w.workweekKey)
        ? {
            premiumPayMinutes: premiumPayByWeek.get(w.workweekKey)!.minutes,
            premiumPayMinor: premiumPayByWeek.get(w.workweekKey)!.minor,
          }
        : {}),
    }));
    const carryIn = new Map<string, CarryInHours>(
      BonusOvertimeCalculator.summarizeWorkweekHours(
        holidayResolution.slices.filter((s) => timecard.carryInIntervalIds.has(s.sourceIntervalId)),
      ).map((week) => [
        week.workweekKey,
        { week, premiumPayMinutes: carryInPremiumMinutes.get(week.workweekKey) ?? 0 },
      ]),
    );
    const lineDates = new Map<string, string>();
    for (const line of lines) {
      if (line.localDate > (lineDates.get(line.workweekKey) ?? '')) {
        lineDates.set(line.workweekKey, line.localDate);
      }
    }
    const bonusResult = this.bonusOvertimeCalculator.calculate(
      timecard,
      policy,
      currentWeeks,
      creditable !== undefined,
      { weeks: additional.weeks, carryIn, lineDates },
    );
    rawAuditEntries.push(...bonusResult.auditEntries);
    for (const item of bonusResult.items) {
      lineCounter += 1;
      const lineId = `line-${lineCounter}`;
      const amount = Money.fromMinorUnits(
        item.amountMinorExact.toDecimalPlaces(0, rounding).toNumber(),
        policy.currency,
      );
      const baseRateMinor = item.rateMinorExact.toDecimalPlaces(0, rounding).toNumber();
      const hoursStr = formatHours(item.minutes);
      const creditAppliedMinor = item.category === 'HOLIDAY_CREDIT_OFFSET' ? amount.minorUnits : 0;
      totalCreditsAppliedMinor += creditAppliedMinor;
      lines.push({
        id: lineId,
        category: item.category,
        workweekKey: item.workweekKey,
        localDate: item.localDate,
        minutes: item.minutes,
        baseRate: Money.fromMinorUnits(baseRateMinor, policy.currency),
        multiplier: item.multiplier,
        amount,
        ruleId: item.ruleId,
      });
      ledgerEntries.push({
        entryId: `ledger-${lineCounter}`,
        payLineId: lineId,
        category: item.category,
        workweekKey: item.workweekKey,
        localDate: item.localDate,
        minutes: item.minutes,
        hours: hoursStr,
        baseRateMinor,
        multiplier: item.multiplier,
        amountMinor: amount.minorUnits,
        creditAppliedMinor,
        ruleId: item.ruleId,
      });
      rawAuditEntries.push({
        ruleId: item.ruleId,
        category: item.category,
        payLineId: lineId,
        workweekKey: item.workweekKey,
        localDate: item.localDate,
        minutes: item.minutes,
        hours: hoursStr,
        rateMinor: baseRateMinor,
        multiplier: item.multiplier,
        amountMinor: amount.minorUnits,
        creditAppliedMinor,
        explanation:
          item.category === 'NONDISCRETIONARY_BONUS'
            ? `NONDISCRETIONARY_BONUS "${item.bonusId}" paid ${item.localDate}: $${amount.toDecimalString()} [${item.ruleId}]`
            : item.explanation !== undefined
              ? `${item.explanation} [${item.ruleId}]`
              : `BONUS_OVERTIME_TRUE_UP "${item.bonusId}"${item.isPriorWorkweek ? ' (prior workweek)' : ''}: ${hoursStr}h overtime in workweek ${item.workweekKey} x bonus regular-rate increase $${item.rateMinorExact.div(100).toFixed(4)}/hr x ${item.multiplier} = $${amount.toDecimalString()} [${item.ruleId}]`,
        metadata: {
          ...(item.bonusId !== undefined ? { bonusId: item.bonusId } : {}),
          exactMinorDecimal: item.amountMinorExact.toString(),
          rateMinorExact: item.rateMinorExact.toString(),
          isPriorWorkweek: item.isPriorWorkweek,
          roundingMode: policy.roundingMode,
        },
      });
    }

    // 6. Aggregate totalsByCategory & grossPay deterministically
    const totalsMap: Record<string, { minutes: number; amountMinor: number }> = {};
    let grossMinor = 0;

    for (const line of lines) {
      grossMinor += line.amount.minorUnits;
      const existing = totalsMap[line.category];
      if (existing) {
        existing.minutes += line.minutes;
        existing.amountMinor += line.amount.minorUnits;
      } else {
        totalsMap[line.category] = {
          minutes: line.minutes,
          amountMinor: line.amount.minorUnits,
        };
      }
    }

    // Sort keys of totalsByCategory deterministically
    const totalsByCategory: Record<string, CategoryTotal> = {};
    for (const key of Object.keys(totalsMap).sort()) {
      totalsByCategory[key] = totalsMap[key]!;
    }

    const grossPay = Money.fromMinorUnits(grossMinor, policy.currency);

    const ledger: PayLedger = {
      currency: policy.currency,
      entries: ledgerEntries,
      totalAmountMinor: grossMinor,
      totalCreditsAppliedMinor,
    };

    const auditTrail: AuditEntry[] = rawAuditEntries.map((entry, idx) => ({
      sequence: idx + 1,
      ...entry,
    }));

    // 7. Deterministic statementId derived from canonical inputs and results
    const canonicalKey = JSON.stringify({
      timecardId: timecard.id,
      employeeId: timecard.employeeId,
      jurisdictionId: policy.jurisdiction.id,
      currency: policy.currency,
      grossMinor,
      lines: lines.map((l) => ({
        category: l.category,
        workweekKey: l.workweekKey,
        localDate: l.localDate,
        minutes: l.minutes,
        multiplier: l.multiplier,
        amountMinor: l.amount.minorUnits,
        ruleId: l.ruleId,
      })),
    });
    const hash = createHash('sha256').update(canonicalKey).digest('hex').slice(0, 16);
    const statementId = `stmt-${hash}`;

    return {
      statementId,
      timecardId: timecard.id,
      employeeId: timecard.employeeId,
      jurisdictionId: policy.jurisdiction.id,
      currency: policy.currency,
      lines,
      ledger,
      totalsByCategory,
      totalWorkedMinutes,
      totalUnworkedHolidayMinutes,
      totalPtoMinutes,
      grossPay,
      workweekHours: bonusResult.workweekHours,
      revisedPriorWorkweeks: bonusResult.revisedPriorWorkweeks,
      auditTrail,
    };
  }

  diff(before: PayStatement, after: PayStatement): PayStatementDiff {
    const allCategories = new Set<string>([
      ...Object.keys(before.totalsByCategory),
      ...Object.keys(after.totalsByCategory),
    ]);

    const categoryDeltas: CategoryDelta[] = [];
    for (const category of [...allCategories].sort()) {
      const b = before.totalsByCategory[category] ?? { minutes: 0, amountMinor: 0 };
      const a = after.totalsByCategory[category] ?? { minutes: 0, amountMinor: 0 };
      const deltaMinutes = a.minutes - b.minutes;
      const deltaAmountMinor = a.amountMinor - b.amountMinor;
      if (deltaMinutes !== 0 || deltaAmountMinor !== 0) {
        categoryDeltas.push({
          category,
          beforeMinutes: b.minutes,
          afterMinutes: a.minutes,
          deltaMinutes,
          beforeAmountMinor: b.amountMinor,
          afterAmountMinor: a.amountMinor,
          deltaAmountMinor,
        });
      }
    }

    const lineSignature = (line: PayLine): string =>
      `${line.category}|${line.workweekKey}|${line.localDate}|${line.minutes}|${line.multiplier}|${line.amount.minorUnits}|${line.ruleId}`;

    const beforeCounts = new Map<string, number>();
    for (const l of before.lines) {
      const sig = lineSignature(l);
      beforeCounts.set(sig, (beforeCounts.get(sig) ?? 0) + 1);
    }

    const afterCounts = new Map<string, number>();
    for (const l of after.lines) {
      const sig = lineSignature(l);
      afterCounts.set(sig, (afterCounts.get(sig) ?? 0) + 1);
    }

    const addedLines: PayLine[] = [];
    const remainingBefore = new Map(beforeCounts);
    for (const l of after.lines) {
      const sig = lineSignature(l);
      const count = remainingBefore.get(sig) ?? 0;
      if (count > 0) {
        remainingBefore.set(sig, count - 1);
      } else {
        addedLines.push(l);
      }
    }

    const removedLines: PayLine[] = [];
    const remainingAfter = new Map(afterCounts);
    for (const l of before.lines) {
      const sig = lineSignature(l);
      const count = remainingAfter.get(sig) ?? 0;
      if (count > 0) {
        remainingAfter.set(sig, count - 1);
      } else {
        removedLines.push(l);
      }
    }

    const grossPayDeltaMinor = after.grossPay.minorUnits - before.grossPay.minorUnits;
    const workedMinutesDelta = after.totalWorkedMinutes - before.totalWorkedMinutes;

    // Compare POLICY_DECISION audit entries between before and after statements
    const decisionKey = (e: AuditEntry): string =>
      `${e.ruleId}|${e.workweekKey ?? ''}|${e.localDate ?? ''}`;

    const beforeDecisions = new Map<string, AuditEntry>();
    for (const entry of before.auditTrail) {
      if (entry.category === 'POLICY_DECISION') {
        beforeDecisions.set(decisionKey(entry), entry);
      }
    }

    const afterDecisions = new Map<string, AuditEntry>();
    for (const entry of after.auditTrail) {
      if (entry.category === 'POLICY_DECISION') {
        afterDecisions.set(decisionKey(entry), entry);
      }
    }

    const allDecisionKeys = new Set<string>([
      ...beforeDecisions.keys(),
      ...afterDecisions.keys(),
    ]);
    const policyDecisionDiff: PolicyDecisionDiffEntry[] = [];

    for (const key of [...allDecisionKeys].sort()) {
      const b = beforeDecisions.get(key);
      const a = afterDecisions.get(key);
      if (!b && a) {
        policyDecisionDiff.push({
          change: 'ADDED',
          ruleId: a.ruleId,
          workweekKey: a.workweekKey,
          localDate: a.localDate,
          afterExplanation: a.explanation,
        });
      } else if (b && !a) {
        policyDecisionDiff.push({
          change: 'REMOVED',
          ruleId: b.ruleId,
          workweekKey: b.workweekKey,
          localDate: b.localDate,
          beforeExplanation: b.explanation,
        });
      } else if (b && a && b.explanation !== a.explanation) {
        policyDecisionDiff.push({
          change: 'CHANGED',
          ruleId: a.ruleId,
          workweekKey: a.workweekKey,
          localDate: a.localDate,
          beforeExplanation: b.explanation,
          afterExplanation: a.explanation,
        });
      }
    }

    return {
      beforeStatementId: before.statementId,
      afterStatementId: after.statementId,
      timecardId: after.timecardId,
      employeeId: after.employeeId,
      currency: after.currency,
      grossPayDeltaMinor,
      workedMinutesDelta,
      categoryDeltas,
      addedLines,
      removedLines,
      policyDecisionDiff,
      hasChanges:
        grossPayDeltaMinor !== 0 ||
        workedMinutesDelta !== 0 ||
        categoryDeltas.length > 0 ||
        addedLines.length > 0 ||
        removedLines.length > 0 ||
        policyDecisionDiff.length > 0,
    };
  }
}
