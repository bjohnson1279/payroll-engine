import type { PayCategory } from '../types.js';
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
  readonly totalsByCategory: Readonly<Record<string, CategoryTotal>>;
  readonly totalWorkedMinutes: number;
  readonly totalUnworkedHolidayMinutes: number;
  readonly grossPay: Money;
  readonly auditTrail: readonly AuditEntry[];
}
