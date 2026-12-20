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
  | 'PTO';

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
