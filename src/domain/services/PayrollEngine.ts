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
} from '../entities/PayStatement.js';
import type { Timecard } from '../entities/Timecard.js';
import type { AuditEntry } from '../value-objects/AuditEntry.js';
import { Money } from '../value-objects/Money.js';
import type { PolicyConfig } from '../value-objects/PolicyConfig.js';
import { HolidayCreditResolver } from './HolidayCreditResolver.js';
import { OvertimeClassifier } from './OvertimeClassifier.js';

function formatHours(minutes: number): string {
  return new Decimal(minutes).div(60).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toString();
}

export class PayrollEngine {
  constructor(
    private readonly overtimeClassifier: OvertimeClassifier = new OvertimeClassifier(),
    private readonly holidayCreditResolver: HolidayCreditResolver = new HolidayCreditResolver(),
  ) {}

  calculate(timecard: Timecard, policy: PolicyConfig): PayStatement {
    const classification = this.overtimeClassifier.classify(timecard, policy);
    const holidayResolution = this.holidayCreditResolver.resolve(
      classification.slices,
      timecard,
      policy,
    );

    const lines: PayLine[] = [];
    const ledgerEntries: PayLedgerEntry[] = [];
    const rawAuditEntries: Omit<AuditEntry, 'sequence'>[] = [
      ...classification.auditEntries,
      ...holidayResolution.auditEntries,
    ];

    let lineCounter = 0;
    let totalWorkedMinutes = 0;
    let totalUnworkedHolidayMinutes = 0;
    let totalPtoMinutes = 0;
    let totalCreditsAppliedMinor = 0;

    // 1. Emit PayLines & PayLedgerEntries for classified slices
    for (const slice of holidayResolution.slices) {
      lineCounter += 1;
      const lineId = `line-${lineCounter}`;
      const payCalc = Money.calculatePay(
        timecard.hourlyRate.minorUnits,
        slice.minutes,
        slice.multiplier,
        policy.roundingMode,
        policy.currency,
      );

      const line: PayLine = {
        id: lineId,
        category: slice.category,
        workweekKey: slice.workweekKey,
        localDate: slice.localDate,
        minutes: slice.minutes,
        baseRate: timecard.hourlyRate,
        multiplier: slice.multiplier,
        amount: payCalc.amount,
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
        baseRateMinor: timecard.hourlyRate.minorUnits,
        multiplier: slice.multiplier,
        amountMinor: payCalc.amount.minorUnits,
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
        rateMinor: timecard.hourlyRate.minorUnits,
        multiplier: slice.multiplier,
        amountMinor: payCalc.amount.minorUnits,
        creditAppliedMinor: 0,
        explanation: `${slice.category}: ${hoursStr}h (${slice.minutes}m) on ${slice.localDate} at $${timecard.hourlyRate.toDecimalString()}/hr x ${slice.multiplier} = $${payCalc.amount.toDecimalString()} [${slice.ruleId}]`,
        metadata: {
          sourceIntervalId: slice.sourceIntervalId,
          exactMinorDecimal: payCalc.exactMinorDecimal,
          roundingMode: policy.roundingMode,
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

    // 3. Aggregate totalsByCategory & grossPay deterministically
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

    // 4. Deterministic statementId derived from canonical inputs and results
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
      hasChanges:
        grossPayDeltaMinor !== 0 ||
        workedMinutesDelta !== 0 ||
        categoryDeltas.length > 0 ||
        addedLines.length > 0 ||
        removedLines.length > 0,
    };
  }
}
