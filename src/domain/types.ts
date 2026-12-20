export type RoundingMode = 'HALF_EVEN' | 'HALF_UP';

export type DailyWindowMode = 'CALENDAR_WORKDAY' | 'ROLLING_24H';

export type HolidayCreditMode = 'NON_PYRAMIDING' | 'OFFSET_WEEKLY_OT' | 'STACK';

export type PayCategory =
  | 'REGULAR'
  | 'OVERTIME_DAILY'
  | 'DOUBLE_TIME_DAILY'
  | 'OVERTIME_WEEKLY'
  | 'OVERTIME_7TH_DAY'
  | 'DOUBLE_TIME_7TH_DAY'
  | 'HOLIDAY_UNWORKED'
  | 'HOLIDAY_WORKED'
  | 'HOLIDAY_CREDIT_OFFSET'
  | 'PTO'
  | 'NONDISCRETIONARY_BONUS'
  | 'BONUS_OVERTIME_TRUE_UP';

/**
 * FLAT_SUM: a fixed amount not tied to output or earnings (attendance, safety, retention).
 * PRODUCTION: varies with output, sales or earnings. The distinction only matters where a
 * jurisdiction prices flat-sum bonuses differently (California, Alvarado v. Dart Container).
 */
export type BonusType = 'FLAT_SUM' | 'PRODUCTION';

/** 29 CFR §778.209(b): when a bonus cannot be traced to specific weeks, spread it equally. */
export type BonusAllocationMethod = 'EQUAL_PER_WEEK' | 'EQUAL_PER_HOUR';

export type WorkIntervalKind = 'WORKED' | 'UNWORKED_HOLIDAY' | 'PTO';

export class NotImplementedError extends Error {
  constructor(member: string) {
    super(`Not implemented: ${member}`);
    this.name = 'NotImplementedError';
  }
}

export class DomainValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DomainValidationError';
  }
}
