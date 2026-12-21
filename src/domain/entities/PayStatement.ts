import type { PayCategory } from '../types.js';
import type { WorkweekHours } from '../value-objects/Bonus.js';
import type { AuditEntry } from '../value-objects/AuditEntry.js';
import type { Money } from '../value-objects/Money.js';

export interface PayLine {
  readonly id: string;
  readonly category: PayCategory;
  readonly workweekKey: string;
  readonly localDate: string;
  readonly minutes: number;
  readonly baseRate: Money;
  readonly multiplier: string;
  readonly amount: Money;
  readonly ruleId: string;
}

export interface PayLedgerEntry {
  readonly entryId: string;
  readonly payLineId: string;
  readonly category: PayCategory;
  readonly workweekKey: string;
  readonly localDate: string;
  readonly minutes: number;
  readonly hours: string;
  readonly baseRateMinor: number;
  readonly multiplier: string;
  readonly amountMinor: number;
  readonly creditAppliedMinor: number;
  readonly ruleId: string;
}

export interface PayLedger {
  readonly currency: string;
  readonly entries: readonly PayLedgerEntry[];
  readonly totalAmountMinor: number;
  readonly totalCreditsAppliedMinor: number;
}

export interface CategoryTotal {
  readonly minutes: number;
  readonly amountMinor: number;
}

export interface PayStatement {
  readonly statementId: string;
  readonly timecardId: string;
  readonly employeeId: string;
  readonly jurisdictionId: string;
  readonly currency: string;
  readonly lines: readonly PayLine[];
  readonly ledger: PayLedger;
  readonly totalsByCategory: Readonly<Record<string, CategoryTotal>>;
  readonly totalWorkedMinutes: number;
  readonly totalUnworkedHolidayMinutes: number;
  readonly totalPtoMinutes: number;
  readonly grossPay: Money;
  /**
   * Worked and overtime minutes per workweek in this pay run (carry-in hours included).
   * Store these: a later pay run passes them back as priorWorkweeks to true up the
   * overtime on a bonus earned across these weeks.
   */
  readonly workweekHours: readonly WorkweekHours[];
  /**
   * Prior workweeks (from the timecard's priorWorkweeks) that this pay run changed, with
   * their totalEarningsMinor and unusedHolidayCreditMinor updated. Store these in place of the
   * old records so a later bonus starts from the right figures.
   */
  readonly revisedPriorWorkweeks: readonly WorkweekHours[];
  readonly auditTrail: readonly AuditEntry[];
}

export interface CategoryDelta {
  readonly category: string;
  readonly beforeMinutes: number;
  readonly afterMinutes: number;
  readonly deltaMinutes: number;
  readonly beforeAmountMinor: number;
  readonly afterAmountMinor: number;
  readonly deltaAmountMinor: number;
}

export interface PolicyDecisionDiffEntry {
  readonly change: 'ADDED' | 'REMOVED' | 'CHANGED';
  readonly ruleId: string;
  readonly workweekKey?: string;
  readonly localDate?: string;
  readonly beforeExplanation?: string;
  readonly afterExplanation?: string;
}

export interface PayStatementDiff {
  readonly beforeStatementId: string;
  readonly afterStatementId: string;
  readonly timecardId: string;
  readonly employeeId: string;
  readonly currency: string;
  readonly grossPayDeltaMinor: number;
  readonly workedMinutesDelta: number;
  readonly categoryDeltas: readonly CategoryDelta[];
  readonly addedLines: readonly PayLine[];
  readonly removedLines: readonly PayLine[];
  readonly policyDecisionDiff: readonly PolicyDecisionDiffEntry[];
  readonly hasChanges: boolean;
}
