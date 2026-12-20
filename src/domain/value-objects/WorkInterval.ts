import { NotImplementedError, type WorkIntervalKind } from '../types.js';

export interface WorkIntervalProps {
  readonly id: string;
  readonly startUtc: string;
  readonly endUtc: string;
  readonly timezone: string;
  readonly kind: WorkIntervalKind;
}

export interface LocalDaySegment {
  readonly sourceIntervalId: string;
  readonly startUtcMillis: number;
  readonly endUtcMillis: number;
  readonly durationMinutes: number;
  readonly localDate: string;
  readonly timezone: string;
  readonly kind: WorkIntervalKind;
}

export class WorkInterval {
  public readonly id: string;
  public readonly startUtc: string;
  public readonly endUtc: string;
  public readonly timezone: string;
  public readonly kind: WorkIntervalKind;

  private constructor(props: WorkIntervalProps) {
    this.id = props.id;
    this.startUtc = props.startUtc;
    this.endUtc = props.endUtc;
    this.timezone = props.timezone;
    this.kind = props.kind;
  }

  static create(_props: WorkIntervalProps): WorkInterval {
    throw new NotImplementedError('WorkInterval.create');
  }

  startMillis(): number {
    throw new NotImplementedError('WorkInterval.startMillis');
  }

  endMillis(): number {
    throw new NotImplementedError('WorkInterval.endMillis');
  }

  durationMinutes(): number {
    throw new NotImplementedError('WorkInterval.durationMinutes');
  }

  localStartDate(): string {
    throw new NotImplementedError('WorkInterval.localStartDate');
  }

  splitByLocalCalendarDay(): LocalDaySegment[] {
    throw new NotImplementedError('WorkInterval.splitByLocalCalendarDay');
  }
}
