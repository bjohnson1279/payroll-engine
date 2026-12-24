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
  | 'BONUS_OVERTIME_TRUE_UP'
  | 'MEAL_PERIOD_PREMIUM'
  | 'REST_PERIOD_PREMIUM'
  | 'SPLIT_SHIFT_PREMIUM'
  | 'REPORTING_TIME_PAY'
  | 'BONUS_PREMIUM_TRUE_UP'
  | 'SHIFT_DIFFERENTIAL'
  | 'COMMISSION'
  | 'PIECE_RATE'
  | 'SERVICE_CHARGE'
  | 'TIPS'
  | 'EARNINGS_OVERTIME_TRUE_UP'
  | 'EARNINGS_PREMIUM_TRUE_UP'
  | 'SALARY'
  | 'SALARY_DEDUCTION';

/**
 * Pay other than hourly wages and bonuses. TIPS are paid out through payroll; CASH_TIPS were
 * kept by the employee and are only reported, so they produce no pay line. SERVICE_CHARGE is a
 * mandatory charge the employer passes on: wages, not a tip.
 */
export type AdditionalEarningType =
  | 'SHIFT_DIFFERENTIAL'
  | 'COMMISSION'
  | 'PIECE_RATE'
  | 'SERVICE_CHARGE'
  | 'TIPS'
  | 'CASH_TIPS';

/**
 * FLAT_SUM: a fixed amount not tied to output or earnings (attendance, safety, retention).
 * PRODUCTION: varies with output, sales or earnings. The distinction only matters where a
 * jurisdiction prices flat-sum bonuses differently (California, Alvarado v. Dart Container).
 * PERCENT_OF_TOTAL_EARNINGS: a percentage of all earnings in the weeks it covers, overtime
 * pay included (29 CFR §778.210). The engine computes the amount, and no overtime true-up is
 * owed on it, because the percentage of the overtime pay already is that overtime.
 */
export type BonusType = 'FLAT_SUM' | 'PRODUCTION' | 'PERCENT_OF_TOTAL_EARNINGS';

export type PayFrequency = 'WEEKLY' | 'BIWEEKLY' | 'SEMI_MONTHLY' | 'MONTHLY';

/**
 * The overtime exemption the employer has determined a salaried employee meets, or NONE for one
 * who earns overtime. The engine checks the salary, never the job duties.
 */
export type SalaryExemption =
  | 'NONE'
  | 'EXECUTIVE'
  | 'ADMINISTRATIVE'
  | 'PROFESSIONAL'
  | 'COMPUTER'
  | 'DOCTOR_OR_LAWYER'
  | 'TEACHER'
  | 'OUTSIDE_SALES';

/** Grounds on which an exempt salary may be reduced (29 CFR 541.602(b)). */
export type UnpaidAbsenceReason =
  | 'PERSONAL'
  | 'SICKNESS'
  | 'DISCIPLINARY_SUSPENSION'
  | 'FAMILY_MEDICAL_LEAVE'
  | 'NO_WORK_ALL_WEEK';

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
