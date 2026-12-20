import type {
  DailyWindowMode,
  HolidayCreditMode,
  PayCategory,
  RoundingMode,
} from '../types.js';

export interface OvertimeTier {
  readonly afterMinutes: number;
  readonly multiplier: string;
  readonly category: PayCategory;
  readonly ruleId: string;
}

export interface DailyWageThresholdRule {
  readonly minWageHourlyMinor: number;
  readonly thresholdMultiplier: string;
  readonly ruleId: string;
}

export interface ConsecutiveDayRule {
  readonly consecutiveDayNumber: number;
  readonly tiers: readonly OvertimeTier[];
  readonly exemptIfWeeklyMinutesAtMost?: number;
  readonly exemptIfMaxDailyMinutesAtMost?: number;
  readonly ruleId: string;
}

export interface JurisdictionPolicy {
  readonly id: string;
  readonly name: string;
  readonly dailyWindowMode: DailyWindowMode;
  readonly dailyOvertimeTiers: readonly OvertimeTier[];
  readonly dailyWageThreshold?: DailyWageThresholdRule;
  readonly weeklyOvertimeThresholdMinutes: number;
  readonly weeklyOvertimeMultiplier: string;
  readonly weeklyOvertimeRuleId: string;
  readonly consecutiveDayRule?: ConsecutiveDayRule;
}

export interface WorkweekConfig {
  /** ISO weekday: 1 = Monday ... 7 = Sunday */
  readonly startDayOfWeek: number;
  /** Local hour 0..23 when the workweek starts */
  readonly startHourLocal: number;
  /** IANA timezone identifier, e.g. 'America/Los_Angeles' */
  readonly timezone: string;
}

export interface HolidayPolicyConfig {
  /** Local YYYY-MM-DD holiday dates */
  readonly holidayDates: readonly string[];
  readonly unworkedHolidayCountsTowardOvertime: boolean;
  readonly unworkedHolidayIncludedInRegularRate: boolean;
  readonly workedHolidayMultiplier: string;
  readonly creditMode: HolidayCreditMode;
}

export interface PolicyConfig {
  readonly jurisdiction: JurisdictionPolicy;
  readonly workweek: WorkweekConfig;
  readonly holiday: HolidayPolicyConfig;
  readonly roundingMode: RoundingMode;
  readonly currency: string;
}
