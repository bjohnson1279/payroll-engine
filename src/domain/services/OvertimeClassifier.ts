import { NotImplementedError, type PayCategory } from '../types.js';
import type { Timecard } from '../entities/Timecard.js';
import type { AuditEntry } from '../value-objects/AuditEntry.js';
import type { PolicyConfig } from '../value-objects/PolicyConfig.js';

export interface ClassifiedSlice {
  readonly sourceIntervalId: string;
  readonly workweekKey: string;
  readonly localDate: string;
  readonly startUtcMillis: number;
  readonly endUtcMillis: number;
  readonly minutes: number;
  readonly category: PayCategory;
  readonly multiplier: string;
  readonly ruleId: string;
  readonly isHolidayDate: boolean;
}

export interface ClassificationResult {
  readonly slices: readonly ClassifiedSlice[];
  readonly auditEntries: readonly Omit<AuditEntry, 'sequence'>[];
}

export class OvertimeClassifier {
  classify(_timecard: Timecard, _policy: PolicyConfig): ClassificationResult {
    throw new NotImplementedError('OvertimeClassifier.classify');
  }
}
