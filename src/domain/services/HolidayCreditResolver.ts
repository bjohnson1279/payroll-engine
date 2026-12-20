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
}

export class HolidayCreditResolver {
  resolve(
    slices: readonly ClassifiedSlice[],
    timecard: Timecard,
    policy: PolicyConfig,
  ): HolidayResolutionResult {
    const { holiday, roundingMode, currency } = policy;
    const workedHolidayMultDec = new Decimal(holiday.workedHolidayMultiplier);
    const auditEntries: Omit<AuditEntry, 'sequence'>[] = [];
    const creditAdjustments: HolidayCreditAdjustment[] = [];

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

      return slice;
    });

    // 2. Group by workweek for credit / stacking resolution
    const workweeks = new Set<string>();
    for (const s of resolvedSlices) {
      workweeks.add(s.workweekKey);
    }

    for (const workweekKey of [...workweeks].sort()) {
      const weekSlices = resolvedSlices.filter((s) => s.workweekKey === workweekKey);
      const holidayWorkedSlices = weekSlices.filter((s) => s.category === 'HOLIDAY_WORKED');
      const weeklyOtSlices = weekSlices.filter((s) => s.category === 'OVERTIME_WEEKLY');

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
        if (weeklyOtSlices.length > 0) {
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
      if (holiday.creditMode === 'OFFSET_WEEKLY_OT' && weeklyOtSlices.length > 0) {
        if (workedHolidayMultDec.lt('1.5')) {
          auditEntries.push({
            ruleId: 'FLSA_7E6_7H_INELIGIBLE_PREMIUM',
            category: 'POLICY_DECISION',
            workweekKey,
            explanation: `Worked holiday multiplier (${holiday.workedHolidayMultiplier}x) is below 1.5x and not creditable toward weekly overtime.`,
          });
          continue;
        }

        // Compute creditable extra premium from worked holiday hours: (multiplier - 1.0) * rate * hours
        let availableHolidayExtraMinor = 0;
        for (const hs of holidayWorkedSlices) {
          const extraMult = new Decimal(hs.multiplier).minus(1);
          if (extraMult.gt(0)) {
            const extraPay = Money.calculatePay(
              timecard.hourlyRate.minorUnits,
              hs.minutes,
              extraMult.toString(),
              roundingMode,
              currency,
            );
            availableHolidayExtraMinor += extraPay.amount.minorUnits;
          }
        }

        // Compute weekly OT extra premium owed: (otMultiplier - 1.0) * rate * hours
        let weeklyOtExtraMinor = 0;
        let totalWeeklyOtMinutes = 0;
        for (const ot of weeklyOtSlices) {
          const otExtraMult = new Decimal(ot.multiplier).minus(1);
          if (otExtraMult.gt(0)) {
            const otExtraPay = Money.calculatePay(
              timecard.hourlyRate.minorUnits,
              ot.minutes,
              otExtraMult.toString(),
              roundingMode,
              currency,
            );
            weeklyOtExtraMinor += otExtraPay.amount.minorUnits;
          }
          totalWeeklyOtMinutes += ot.minutes;
        }

        const creditMinor = Math.min(availableHolidayExtraMinor, weeklyOtExtraMinor);
        if (creditMinor > 0) {
          const lastOtSlice = weeklyOtSlices[weeklyOtSlices.length - 1]!;
          const explanation = `Credited $${Money.fromMinorUnits(creditMinor, currency).toDecimalString()} of worked holiday premium (${holiday.workedHolidayMultiplier}x) against weekly overtime premium (FLSA §7(e)(6)/§7(h) style).`;
          creditAdjustments.push({
            workweekKey,
            localDate: lastOtSlice.localDate,
            minutes: totalWeeklyOtMinutes,
            multiplier: holiday.workedHolidayMultiplier,
            creditAmountMinor: -creditMinor,
            ruleId: 'FLSA_7E6_7H_HOLIDAY_CREDIT_OFFSET',
            explanation,
          });
        }
      }
    }

    return {
      slices: resolvedSlices,
      creditAdjustments,
      auditEntries,
    };
  }
}
