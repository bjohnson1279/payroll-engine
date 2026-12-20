import { NotImplementedError } from '../types.js';
import type { Money } from '../value-objects/Money.js';
import type { WorkInterval } from '../value-objects/WorkInterval.js';

export interface TimecardProps {
  readonly id: string;
  readonly employeeId: string;
  readonly hourlyRate: Money;
  readonly intervals: readonly WorkInterval[];
}

export class Timecard {
  public readonly id: string;
  public readonly employeeId: string;
  public readonly hourlyRate: Money;
  public readonly intervals: readonly WorkInterval[];

  private constructor(props: TimecardProps) {
    this.id = props.id;
    this.employeeId = props.employeeId;
    this.hourlyRate = props.hourlyRate;
    this.intervals = props.intervals;
  }

  static create(_props: TimecardProps): Timecard {
    throw new NotImplementedError('Timecard.create');
  }
}
