import { DateTime, IANAZone } from 'luxon';
import { DomainValidationError, type WorkIntervalKind } from '../types.js';

export interface WorkIntervalProps {
  readonly id: string;
  readonly startUtc: string;
  readonly endUtc: string;
  readonly timezone: string;
  readonly kind: WorkIntervalKind;
  /** Optional shift-specific hourly rate in minor units (overrides Timecard.hourlyRate for multi-rate payruns). */
  readonly hourlyRateMinor?: number;
}

export interface LocalDaySegment {
  readonly sourceIntervalId: string;
  readonly startUtcMillis: number;
  readonly endUtcMillis: number;
  readonly durationMinutes: number;
  readonly localDate: string;
  readonly timezone: string;
  readonly kind: WorkIntervalKind;
  readonly hourlyRateMinor?: number;
}

const VALID_KINDS = new Set<WorkIntervalKind>(['WORKED', 'UNWORKED_HOLIDAY', 'PTO']);
const EXPLICIT_TZ_OFFSET_REGEX = /(?:[Zz]|[+-]\d{2}:?\d{2})$/;

export class WorkInterval {
  public readonly id: string;
  public readonly startUtc: string;
  public readonly endUtc: string;
  public readonly timezone: string;
  public readonly kind: WorkIntervalKind;
  public readonly hourlyRateMinor?: number;
  private readonly _startMillis: number;
  private readonly _endMillis: number;

  private constructor(props: WorkIntervalProps, startMillis: number, endMillis: number) {
    this.id = props.id;
    this.startUtc = props.startUtc;
    this.endUtc = props.endUtc;
    this.timezone = props.timezone;
    this.kind = props.kind;
    this.hourlyRateMinor = props.hourlyRateMinor;
    this._startMillis = startMillis;
    this._endMillis = endMillis;
  }

  static create(props: WorkIntervalProps): WorkInterval {
    if (!props.id || props.id.trim().length === 0) {
      throw new DomainValidationError('WorkInterval id must be a non-empty string');
    }
    if (!IANAZone.isValidZone(props.timezone)) {
      throw new DomainValidationError(`Invalid IANA timezone: "${props.timezone}"`);
    }
    if (!VALID_KINDS.has(props.kind)) {
      throw new DomainValidationError(`Invalid WorkInterval kind: "${String(props.kind)}"`);
    }
    if (
      props.hourlyRateMinor !== undefined &&
      (!Number.isSafeInteger(props.hourlyRateMinor) || props.hourlyRateMinor < 0)
    ) {
      throw new DomainValidationError(
        `WorkInterval hourlyRateMinor must be a non-negative safe integer, received: ${props.hourlyRateMinor}`,
      );
    }

    if (!EXPLICIT_TZ_OFFSET_REGEX.test(props.startUtc.trim())) {
      throw new DomainValidationError(
        `WorkInterval startUtc must include an explicit UTC designator (Z) or numeric offset (±HH:MM): "${props.startUtc}"`,
      );
    }
    if (!EXPLICIT_TZ_OFFSET_REGEX.test(props.endUtc.trim())) {
      throw new DomainValidationError(
        `WorkInterval endUtc must include an explicit UTC designator (Z) or numeric offset (±HH:MM): "${props.endUtc}"`,
      );
    }

    const start = DateTime.fromISO(props.startUtc, { zone: 'utc' });
    const end = DateTime.fromISO(props.endUtc, { zone: 'utc' });

    if (!start.isValid) {
      throw new DomainValidationError(`Invalid startUtc timestamp: "${props.startUtc}"`);
    }
    if (!end.isValid) {
      throw new DomainValidationError(`Invalid endUtc timestamp: "${props.endUtc}"`);
    }

    const startMillis = start.toMillis();
    const endMillis = end.toMillis();

    if (endMillis <= startMillis) {
      throw new DomainValidationError(
        `WorkInterval endUtc (${props.endUtc}) must be strictly after startUtc (${props.startUtc})`,
      );
    }

    return new WorkInterval(
      {
        ...props,
        startUtc: start.toISO() ?? props.startUtc,
        endUtc: end.toISO() ?? props.endUtc,
      },
      startMillis,
      endMillis,
    );
  }

  startMillis(): number {
    return this._startMillis;
  }

  endMillis(): number {
    return this._endMillis;
  }

  durationMinutes(): number {
    return (this._endMillis - this._startMillis) / 60_000;
  }

  localStartDate(targetTimezone?: string): string {
    const tz = targetTimezone ?? this.timezone;
    const dt = DateTime.fromMillis(this._startMillis, { zone: tz });
    const isoDate = dt.toISODate();
    if (!isoDate) {
      throw new DomainValidationError(`Unable to resolve localStartDate in timezone "${tz}"`);
    }
    return isoDate;
  }

  splitByLocalCalendarDay(targetTimezone?: string): LocalDaySegment[] {
    const tz = targetTimezone ?? this.timezone;
    if (!IANAZone.isValidZone(tz)) {
      throw new DomainValidationError(`Invalid IANA timezone: "${tz}"`);
    }

    const segments: LocalDaySegment[] = [];
    let cursor = DateTime.fromMillis(this._startMillis, { zone: tz });
    const end = DateTime.fromMillis(this._endMillis, { zone: tz });

    while (cursor.toMillis() < end.toMillis()) {
      const nextMidnight = cursor.plus({ days: 1 }).startOf('day');
      const segEnd = nextMidnight.toMillis() < end.toMillis() ? nextMidnight : end;
      const segStartMs = cursor.toMillis();
      const segEndMs = segEnd.toMillis();
      const localDate = cursor.toISODate();
      if (!localDate) {
        throw new DomainValidationError(`Unable to resolve localDate in timezone "${tz}"`);
      }

      segments.push({
        sourceIntervalId: this.id,
        startUtcMillis: segStartMs,
        endUtcMillis: segEndMs,
        durationMinutes: (segEndMs - segStartMs) / 60_000,
        localDate,
        timezone: tz,
        kind: this.kind,
        hourlyRateMinor: this.hourlyRateMinor,
      });

      cursor = segEnd;
    }

    return segments;
  }
}
