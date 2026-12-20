import type { PayCategory } from '../types.js';

export interface AuditEntry {
  readonly sequence: number;
  readonly ruleId: string;
  readonly category: PayCategory | 'POLICY_DECISION' | 'ROUNDING';
  readonly payLineId?: string;
  readonly workweekKey?: string;
  readonly localDate?: string;
  readonly minutes?: number;
  readonly hours?: string;
  readonly rateMinor?: number;
  readonly multiplier?: string;
  readonly amountMinor?: number;
  readonly creditAppliedMinor?: number;
  readonly explanation: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}
