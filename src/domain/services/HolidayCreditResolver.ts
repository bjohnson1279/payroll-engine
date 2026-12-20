import { NotImplementedError } from '../types.js';
import type { Timecard } from '../entities/Timecard.js';
import type { AuditEntry } from '../value-objects/AuditEntry.js';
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
    _slices: readonly ClassifiedSlice[],
    _timecard: Timecard,
    _policy: PolicyConfig,
  ): HolidayResolutionResult {
    throw new NotImplementedError('HolidayCreditResolver.resolve');
  }
}
