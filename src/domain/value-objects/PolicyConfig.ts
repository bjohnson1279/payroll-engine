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

export interface MinimumWageStep {
  /** Local YYYY-MM-DD date the rate takes effect (inclusive). */
  readonly effectiveDate: string;
  readonly hourlyMinor: number;
}

export interface MinimumWageRule {
  /** Rate steps; the latest step whose effectiveDate is on or before a worked date applies. */
  readonly schedule: readonly MinimumWageStep[];
  readonly ruleId: string;
  readonly description?: string;
}

/**
 * Overtime after N consecutive worked hours regardless of the workday boundary
 * (e.g., Colorado COMPS Order Rule 4.1.1: over 12 consecutive hours).
 */
export interface ConsecutiveHoursRule {
  readonly afterMinutes: number;
  readonly multiplier: string;
  readonly category: PayCategory;
  readonly ruleId: string;
  /**
   * Gaps between worked intervals up to this many minutes (e.g., a duty-free meal period)
   * do not break the consecutive run; the gap itself is not counted as worked time.
   */
  readonly breakToleranceMinutes: number;
}

export interface ConsecutiveDayRule {
  readonly consecutiveDayNumber: number;
  readonly tiers: readonly OvertimeTier[];
  readonly exemptIfWeeklyMinutesAtMost?: number;
  readonly exemptIfMaxDailyMinutesAtMost?: number;
  readonly ruleId: string;
}

export interface AlternativeWorkweekConfig {
  readonly enabled: boolean;
  /** Straight-time daily limit in minutes before daily 1.5x OT kicks in (e.g., 600 for 4/10). */
  readonly dailyStraightTimeLimitMinutes: number;
  /** Optional daily double-time threshold in minutes (e.g., 720 = 12h in CA). */
  readonly dailyDoubleTimeThresholdMinutes?: number;
  /** Scheduled workdays per workweek (e.g., 4 for 4/10). */
  readonly scheduledWorkdaysPerWeek?: number;
  /**
   * Optional explicit ISO weekdays (1=Mon..7=Sun) designated as scheduled workdays.
   * When omitted, the first `scheduledWorkdaysPerWeek` distinct worked dates in a workweek
   * are treated as scheduled and any additional worked dates are treated as unscheduled.
   */
  readonly scheduledDaysOfWeek?: readonly number[];
  /**
   * Optional overtime tiers applied on unscheduled workdays (e.g., CA IWC Wage Orders:
   * 1.5x for the first 8h and 2.0x after 8h on days worked outside the 4/10 schedule).
   */
  readonly unscheduledDayTiers?: readonly OvertimeTier[];
  readonly ruleId: string;
  readonly description?: string;
}

export interface EmployerCoverageOverride {
  /** Number of employees at the employer (used with minEmployeesForDailyOvertime). */
  readonly employeeCount?: number;
  /** Minimum employee headcount required for state daily OT to apply (e.g., 4 in AK). */
  readonly minEmployeesForDailyOvertime?: number;
  /** Explicitly mark employer/employee as non-covered/exempt from state daily OT. */
  readonly nonCoveredExemptFromDailyOvertime?: boolean;
  /** Optional weekly OT threshold override in minutes (e.g., agricultural/small-employer). */
  readonly weeklyOvertimeThresholdOverrideMinutes?: number;
  readonly ruleId: string;
  readonly description?: string;
}

/**
 * Jurisdiction rule for the overtime owed on a flat-sum bonus when it departs from the FLSA
 * method (bonus / all hours worked x 0.5 per overtime hour). California (Alvarado v. Dart
 * Container, 2018): bonus / non-overtime hours, times the full overtime multiplier.
 */
export interface FlatSumBonusOvertimeRule {
  readonly method: 'NON_OVERTIME_HOURS_FULL_MULTIPLIER';
  readonly ruleId: string;
  readonly description?: string;
}

export interface StateLocalOverrideHooks {
  readonly overrideId: string;
  readonly description?: string;
  readonly dailyWindowMode?: DailyWindowMode;
  readonly dailyOvertimeTiers?: readonly OvertimeTier[];
  readonly dailyWageThreshold?: DailyWageThresholdRule | null;
  readonly weeklyOvertimeThresholdMinutes?: number;
  readonly weeklyOvertimeMultiplier?: string;
  readonly weeklyOvertimeRuleId?: string;
  readonly consecutiveDayRule?: ConsecutiveDayRule | null;
  readonly consecutiveHoursRule?: ConsecutiveHoursRule | null;
  readonly alternativeWorkweek?: AlternativeWorkweekConfig | null;
  readonly employerCoverage?: EmployerCoverageOverride | null;
  /** Replace the minimum wage (e.g., a higher city/county ordinance), or null to disable the check. */
  readonly minimumWage?: MinimumWageRule | null;
  /** Replace the flat-sum bonus overtime rule, or null to use the FLSA method. */
  readonly flatSumBonusOvertime?: FlatSumBonusOvertimeRule | null;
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
  readonly consecutiveHoursRule?: ConsecutiveHoursRule;
  readonly alternativeWorkweek?: AlternativeWorkweekConfig;
  readonly employerCoverage?: EmployerCoverageOverride;
  readonly minimumWage?: MinimumWageRule;
  /** Absent: flat-sum bonuses use the FLSA method, like production bonuses. */
  readonly flatSumBonusOvertime?: FlatSumBonusOvertimeRule;
  readonly appliedOverrides?: readonly string[];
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
  readonly ptoCountsTowardOvertime?: boolean;
  readonly workedHolidayMultiplier: string;
  readonly creditMode: HolidayCreditMode;
  /**
   * Optional explicit boolean alias for anti-double-dipping credit rules.
   * When provided without an explicit creditMode override, `true` enforces
   * `OFFSET_WEEKLY_OT` and `false` enforces `STACK`.
   */
  readonly creditTowardOvertime?: boolean;
  /**
   * Under OFFSET_WEEKLY_OT mode, allow qualifying worked-holiday premiums to credit
   * against OVERTIME_DAILY / DOUBLE_TIME_DAILY in the same workweek (default: false).
   */
  readonly creditAgainstDailyOvertime?: boolean;
  /**
   * Under OFFSET_WEEKLY_OT mode, allow qualifying worked-holiday premiums to credit
   * against OVERTIME_7TH_DAY / DOUBLE_TIME_7TH_DAY in the same workweek (default: false).
   */
  readonly creditAgainstSeventhDayOvertime?: boolean;
}

export interface PolicyConfig {
  readonly jurisdiction: JurisdictionPolicy;
  readonly workweek: WorkweekConfig;
  readonly holiday: HolidayPolicyConfig;
  readonly roundingMode: RoundingMode;
  readonly currency: string;
}

/**
 * Domain alias for PolicyConfig representing a complete jurisdiction + workweek + holiday rule set.
 */
export type PolicyRuleSet = PolicyConfig;
