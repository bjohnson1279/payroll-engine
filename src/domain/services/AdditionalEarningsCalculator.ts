import { Decimal } from 'decimal.js';
import { DateTime } from 'luxon';
import type { Timecard } from '../entities/Timecard.js';
import { DomainValidationError, type AdditionalEarningType, type PayCategory } from '../types.js';
import { OUTPUT_TYPES, TIP_TYPES, type AdditionalEarning } from '../value-objects/AdditionalEarning.js';
import type { AuditEntry } from '../value-objects/AuditEntry.js';
import type { PolicyConfig } from '../value-objects/PolicyConfig.js';
import { applicableMinimumWage, applicableTipCredit } from './minimumWage.js';
import type { ClassifiedSlice } from './OvertimeClassifier.js';
import { resolveWorkweekKey } from './WorkdaySegmenter.js';

export const ADDITIONAL_EARNING_RULE_IDS: Readonly<Record<AdditionalEarningType, string>> = {
  SHIFT_DIFFERENTIAL: 'FLSA_778_207_SHIFT_DIFFERENTIAL',
  COMMISSION: 'FLSA_778_117_COMMISSION',
  PIECE_RATE: 'FLSA_778_111_PIECE_RATE',
  SERVICE_CHARGE: 'FLSA_531_55_SERVICE_CHARGE',
  TIPS: 'FLSA_531_60_TIPS_EXCLUDED',
  CASH_TIPS: 'FLSA_531_60_TIPS_EXCLUDED',
};

/** Earnings by how their overtime is priced where a jurisdiction has a flat-sum rule. */
export interface EarningsSplit {
  /** Varies with hours or output: divided by all hours worked. */
  readonly variable: Decimal;
  /** Fixed per shift: priced like a flat-sum bonus. */
  readonly flat: Decimal;
}

/** What additional earnings add to one workweek's regular rate. */
export interface WeekEarnings {
  readonly included: EarningsSplit;
  /** The part of `included` that a prior pay period of a shared workweek already counted. */
  readonly carriedIn: EarningsSplit;
  /** Paid earnings that belong in the week's total earnings (excludes tips and tip credit). */
  readonly paidMinor: Decimal;
}

export interface AdditionalEarningPayItem {
  readonly category: Extract<
    PayCategory,
    'SHIFT_DIFFERENTIAL' | 'COMMISSION' | 'PIECE_RATE' | 'SERVICE_CHARGE' | 'TIPS'
  >;
  readonly earningId: string;
  readonly workweekKey: string;
  readonly localDate: string;
  readonly minutes: number;
  readonly rateMinor: number;
  readonly amountMinorExact: Decimal;
  readonly ruleId: string;
  readonly explanation: string;
}

export interface AdditionalEarningsResult {
  readonly items: readonly AdditionalEarningPayItem[];
  readonly auditEntries: readonly Omit<AuditEntry, 'sequence'>[];
  readonly weeks: ReadonlyMap<string, WeekEarnings>;
  /** Pay for output earned on one date, by that date. */
  readonly outputMinorByDate: ReadonlyMap<string, number>;
}

interface WeekTotals {
  variable: Decimal;
  flat: Decimal;
  carriedVariable: Decimal;
  carriedFlat: Decimal;
  paidMinor: Decimal;
  tips: Decimal;
  output: Decimal;
}

const dollars = (minor: Decimal | number): string => new Decimal(minor).div(100).toFixed(2);

const isPaidWork = (slice: ClassifiedSlice): boolean =>
  slice.category !== 'HOLIDAY_UNWORKED' && slice.category !== 'PTO';

/**
 * Turns shift differentials, commissions, piece rates, service charges and tips into pay
 * lines, and works out how much of them counts toward each workweek's regular rate (29 CFR
 * 778.111, .117-.120, .207; 531.55, 531.60). The overtime they add is priced by
 * BonusOvertimeCalculator, the same way as a bonus.
 */
export class AdditionalEarningsCalculator {
  calculate(
    timecard: Timecard,
    policy: PolicyConfig,
    slices: readonly ClassifiedSlice[],
    /** Workweeks this pay run covers even without recorded hours. */
    salariedWeeks: readonly string[] = [],
  ): AdditionalEarningsResult {
    const items: AdditionalEarningPayItem[] = [];
    const auditEntries: Omit<AuditEntry, 'sequence'>[] = [];
    const outputMinorByDate = new Map<string, number>();
    const weeks = new Map<string, WeekTotals>();
    const totalsOf = (key: string): WeekTotals => {
      let w = weeks.get(key);
      if (!w) {
        const zero = new Decimal(0);
        w = { variable: zero, flat: zero, carriedVariable: zero, carriedFlat: zero, paidMinor: zero, tips: zero, output: zero };
        weeks.set(key, w);
      }
      return w;
    };

    const workedSlices = slices.filter(isPaidWork);
    const workedMinutes = new Map<string, number>(salariedWeeks.map((key) => [key, 0]));
    for (const w of timecard.priorWorkweeks) workedMinutes.set(w.workweekKey, w.workedMinutes);
    for (const s of workedSlices) {
      workedMinutes.set(s.workweekKey, (workedMinutes.get(s.workweekKey) ?? 0) + s.minutes);
    }

    const include = (earning: AdditionalEarning, key: string, minor: Decimal, isCarryIn: boolean): void => {
      const w = totalsOf(key);
      if (TIP_TYPES.has(earning.type)) {
        w.tips = w.tips.add(minor);
        return;
      }
      if (earning.type === 'SHIFT_DIFFERENTIAL' && earning.hourly === undefined) {
        w.flat = w.flat.add(minor);
        if (isCarryIn) w.carriedFlat = w.carriedFlat.add(minor);
      } else {
        w.variable = w.variable.add(minor);
        if (isCarryIn) w.carriedVariable = w.carriedVariable.add(minor);
      }
      if (OUTPUT_TYPES.has(earning.type)) w.output = w.output.add(minor);
      w.paidMinor = w.paidMinor.add(this.round(minor, policy));
    };

    for (const earning of timecard.additionalEarnings) {
      const money = earning.amount ?? earning.hourly!;
      if (money.currency !== policy.currency) {
        throw new DomainValidationError(
          `Additional earning "${earning.id}" is in ${money.currency}, but the pay run is in ${policy.currency}`,
        );
      }
      const ruleId = ADDITIONAL_EARNING_RULE_IDS[earning.type];
      const note = earning.description ? ` (${earning.description})` : '';

      if (earning.hourly) {
        const rateMinor = earning.hourly.minorUnits;
        const ids = new Set(earning.entryIds);
        const groups = new Map<string, { key: string; date: string; carryIn: boolean; minutes: number }>();
        for (const s of workedSlices) {
          if (!ids.has(s.sourceIntervalId)) continue;
          const carryIn = timecard.carryInIntervalIds.has(s.sourceIntervalId);
          const id = `${s.workweekKey}|${s.localDate}|${carryIn}`;
          const g = groups.get(id) ?? { key: s.workweekKey, date: s.localDate, carryIn, minutes: 0 };
          g.minutes += s.minutes;
          groups.set(id, g);
        }
        for (const g of [...groups.values()].sort((a, b) => a.date.localeCompare(b.date))) {
          const amount = new Decimal(rateMinor).mul(g.minutes).div(60);
          include(earning, g.key, amount, g.carryIn);
          if (g.carryIn) continue;
          items.push({
            category: 'SHIFT_DIFFERENTIAL',
            earningId: earning.id,
            workweekKey: g.key,
            localDate: g.date,
            minutes: g.minutes,
            rateMinor,
            amountMinorExact: amount,
            ruleId,
            explanation: `SHIFT_DIFFERENTIAL "${earning.id}"${note}: ${g.minutes / 60}h on ${g.date} x $${dollars(rateMinor)}/hr`,
          });
        }
        continue;
      }

      const amount = new Decimal(earning.amount!.minorUnits);
      let workweekKey: string;
      if (earning.earnedWorkweekKeys) {
        const keys = [...earning.earnedWorkweekKeys].sort();
        const missing = keys.find((k) => !workedMinutes.has(k));
        if (missing) {
          throw new DomainValidationError(
            `Additional earning "${earning.id}" was earned in workweek ${missing}, but this pay run has no hours for it. ` +
              'Supply that week in priorWorkweeks (use workedMinutes 0 if no hours were worked).',
          );
        }
        const totalMinutes = keys.reduce((sum, k) => sum + workedMinutes.get(k)!, 0);
        const perHour = earning.allocation === 'EQUAL_PER_HOUR';
        if (perHour && totalMinutes === 0) {
          throw new DomainValidationError(
            `Additional earning "${earning.id}" is allocated per hour, but no hours were worked in its workweeks`,
          );
        }
        for (const k of keys) {
          include(
            earning,
            k,
            perHour ? amount.mul(workedMinutes.get(k)!).div(totalMinutes) : amount.div(keys.length),
            false,
          );
        }
        workweekKey = keys[keys.length - 1]!;
      } else {
        const date = earning.earnedOn!;
        const noon = DateTime.fromISO(`${date}T12:00:00`, { zone: policy.workweek.timezone });
        workweekKey = resolveWorkweekKey(noon.toMillis(), policy.workweek);
        include(earning, workweekKey, amount, earning.isCarryIn === true);
        if (OUTPUT_TYPES.has(earning.type)) {
          outputMinorByDate.set(date, (outputMinorByDate.get(date) ?? 0) + amount.toNumber());
        }
      }
      if (earning.isCarryIn || earning.type === 'CASH_TIPS') continue;
      items.push({
        category: earning.type,
        earningId: earning.id,
        workweekKey,
        localDate: (earning.paidOn ?? earning.earnedOn)!,
        minutes: 0,
        rateMinor: amount.toNumber(),
        amountMinorExact: amount,
        ruleId,
        explanation: `${earning.type} "${earning.id}"${note}${
          earning.earnedWorkweekKeys ? `, earned over ${earning.earnedWorkweekKeys.length} workweek(s),` : ''
        } paid`,
      });
    }

    this.applyTipCredit(timecard, policy, workedSlices, totalsOf, auditEntries);
    this.assertOutputPay(timecard, policy, workedSlices, weeks);

    for (const [workweekKey, w] of weeks) {
      if (w.tips.isZero()) continue;
      auditEntries.push({
        ruleId: ADDITIONAL_EARNING_RULE_IDS.TIPS,
        category: 'POLICY_DECISION',
        workweekKey,
        explanation: `$${dollars(w.tips)} of tips in workweek ${workweekKey} is left out of the regular rate: customers paid it, not the employer (29 CFR 531.60).`,
        metadata: { tipsMinor: w.tips.toNumber() },
      });
    }

    return {
      items,
      auditEntries: auditEntries.sort(
        (a, b) => (a.workweekKey ?? '').localeCompare(b.workweekKey ?? '') || a.ruleId.localeCompare(b.ruleId),
      ),
      weeks: new Map(
        [...weeks].map(([key, w]) => [
          key,
          {
            included: { variable: w.variable, flat: w.flat },
            carriedIn: { variable: w.carriedVariable, flat: w.carriedFlat },
            paidMinor: w.paidMinor,
          },
        ]),
      ),
      outputMinorByDate,
    };
  }

  private round(minor: Decimal, policy: PolicyConfig): Decimal {
    return minor.toDecimalPlaces(
      0,
      policy.roundingMode === 'HALF_EVEN' ? Decimal.ROUND_HALF_EVEN : Decimal.ROUND_HALF_UP,
    );
  }

  /**
   * A tip credit is part of the regular rate although it is not paid (29 CFR 531.60), so
   * overtime comes to 1.5 x the full minimum wage less the credit. Tips must cover the credit in
   * each workweek (531.59).
   */
  private applyTipCredit(
    timecard: Timecard,
    policy: PolicyConfig,
    workedSlices: readonly ClassifiedSlice[],
    totalsOf: (key: string) => WeekTotals,
    auditEntries: Omit<AuditEntry, 'sequence'>[],
  ): void {
    const intervals = new Map(timecard.intervals.map((i) => [i.id, i]));
    const credits = new Map(
      timecard.intervals.filter((i) => i.tipCreditMinor > 0).map((i) => [i.id, i.tipCreditMinor]),
    );
    const byWeek = new Map<string, { credit: Decimal; carried: Decimal; ruleId: string }>();
    for (const s of workedSlices) {
      const hourly = credits.get(s.sourceIntervalId);
      if (hourly === undefined) continue;
      const rule = applicableTipCredit(policy, intervals.get(s.sourceIntervalId), s.localDate);
      if (!rule) {
        throw new DomainValidationError(
          `Entry "${s.sourceIntervalId}" takes a tip credit, but ${policy.jurisdiction.id} has no tip credit: pay at least the full minimum wage`,
        );
      }
      if (hourly > rule.maximumHourlyMinor) {
        throw new DomainValidationError(
          `Entry "${s.sourceIntervalId}" takes a tip credit of $${dollars(hourly)}/hr, more than the ${rule.place} maximum of $${dollars(rule.maximumHourlyMinor)}/hr [${rule.ruleId}]`,
        );
      }
      const w = byWeek.get(s.workweekKey) ?? { credit: new Decimal(0), carried: new Decimal(0), ruleId: rule.ruleId };
      const amount = new Decimal(hourly).mul(s.minutes).div(60);
      w.credit = w.credit.add(amount);
      if (timecard.carryInIntervalIds.has(s.sourceIntervalId)) w.carried = w.carried.add(amount);
      byWeek.set(s.workweekKey, w);
    }
    for (const [workweekKey, { credit, carried, ruleId }] of byWeek) {
      const totals = totalsOf(workweekKey);
      if (totals.tips.lt(credit)) {
        throw new DomainValidationError(
          `Workweek ${workweekKey} takes $${dollars(credit)} of tip credit, but only $${dollars(totals.tips)} of tips are reported: the employer must pay the difference in wages [${ruleId}]`,
        );
      }
      totals.variable = totals.variable.add(credit);
      totals.carriedVariable = totals.carriedVariable.add(carried);
      auditEntries.push({
        ruleId,
        category: 'POLICY_DECISION',
        workweekKey,
        explanation: `Tip credit of $${dollars(credit)} in workweek ${workweekKey} is covered by $${dollars(totals.tips)} of tips and counts in the regular rate, but is not paid (29 CFR 531.60).`,
        metadata: { tipCreditMinorExact: credit.toString(), tipsMinor: totals.tips.toNumber() },
      });
    }
  }

  /** Hours paid by output must earn at least minimum wage over the workweek. */
  private assertOutputPay(
    timecard: Timecard,
    policy: PolicyConfig,
    workedSlices: readonly ClassifiedSlice[],
    weeks: ReadonlyMap<string, WeekTotals>,
  ): void {
    const outputIntervals = new Map(timecard.intervals.filter((i) => i.paidByOutput).map((i) => [i.id, i]));
    const required = new Map<
      string,
      { minor: Decimal; minutes: number; paidHere: boolean; places: Set<string>; ruleIds: Set<string> }
    >();
    for (const s of workedSlices) {
      const interval = outputIntervals.get(s.sourceIntervalId);
      if (!interval) continue;
      if (s.category === 'HOLIDAY_WORKED' && new Decimal(policy.holiday.workedHolidayMultiplier).gt(1)) {
        throw new DomainValidationError(
          `Entry "${s.sourceIntervalId}" is paidByOutput on holiday ${s.localDate}, but a holiday premium needs an hourly rate: pay those hours by the hour, or leave the date out of holidayDates`,
        );
      }
      const r = required.get(s.workweekKey) ?? {
        minor: new Decimal(0),
        minutes: 0,
        paidHere: false,
        places: new Set<string>(),
        ruleIds: new Set<string>(),
      };
      const minimum = applicableMinimumWage(policy, interval, s.localDate);
      if (minimum) {
        r.places.add(minimum.place);
        r.ruleIds.add(minimum.ruleId);
      }
      r.minor = r.minor.add(new Decimal(minimum?.hourlyMinor ?? 0).mul(s.minutes).div(60));
      r.minutes += s.minutes;
      r.paidHere ||= !timecard.carryInIntervalIds.has(s.sourceIntervalId);
      required.set(s.workweekKey, r);
    }
    for (const [workweekKey, r] of required) {
      if (!r.paidHere) continue;
      const paid = weeks.get(workweekKey)?.output ?? new Decimal(0);
      if (paid.isZero()) {
        throw new DomainValidationError(
          `Workweek ${workweekKey} has ${r.minutes / 60}h marked paidByOutput, but no piece-rate, commission or service-charge earnings`,
        );
      }
      if (paid.lt(r.minor)) {
        throw new DomainValidationError(
          `Workweek ${workweekKey} pays $${dollars(paid)} for ${r.minutes / 60}h paid by output, below the ${[...r.places].join(' and ')} minimum wage of $${dollars(r.minor)} for those hours [${[...r.ruleIds].join(', ')}]`,
        );
      }
    }
  }
}
