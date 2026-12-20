import { NotImplementedError } from '../types.js';
import type { PayStatement } from '../entities/PayStatement.js';
import type { Timecard } from '../entities/Timecard.js';
import type { PolicyConfig } from '../value-objects/PolicyConfig.js';
import { HolidayCreditResolver } from './HolidayCreditResolver.js';
import { OvertimeClassifier } from './OvertimeClassifier.js';

export class PayrollEngine {
  constructor(
    private readonly overtimeClassifier: OvertimeClassifier = new OvertimeClassifier(),
    private readonly holidayCreditResolver: HolidayCreditResolver = new HolidayCreditResolver(),
  ) {}

  calculate(_timecard: Timecard, _policy: PolicyConfig): PayStatement {
    throw new NotImplementedError('PayrollEngine.calculate');
  }
}
