import type {
  DailyWindowMode,
  HolidayCreditMode,
  PayCategory,
  RoundingMode,
  SalaryExemption,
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
  /** Last date the schedule was confirmed for. Set on every preset; see loadedRates(). */
  readonly ratesKnownThrough?: string;
  /** Official page the schedule was read from. */
  readonly source?: string;
}

export interface WeeklySalaryStep {
  /** Local YYYY-MM-DD date the minimum takes effect (inclusive). */
  readonly effectiveDate: string;
  /** Minor units per week; a fraction where the law sets an annual amount. */
  readonly weeklyMinor: number;
}

/** The least salary an employee can be paid and still be exempt from overtime. */
export interface ExemptSalaryRule {
  readonly ruleId: string;
  readonly schedule: readonly WeeklySalaryStep[];
  /** Used for the COMPUTER exemption instead of `schedule`, where the law sets its own amount. */
  readonly computerSchedule?: readonly WeeklySalaryStep[];
  /** Exemptions with no salary requirement, and so no limits on salary deductions either. */
  readonly notRequiredFor?: readonly SalaryExemption[];
  /** The weekly salary must also cover minimum wage for every hour worked (Colorado). */
  readonly mustCoverMinimumWage?: boolean;
  readonly description?: string;
  /** Last date the schedule was confirmed for. Set on every preset; see loadedSalaryMinimums(). */
  readonly ratesKnownThrough?: string;
  /** Official page the schedule was read from. */
  readonly source?: string;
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

/** A tip credit toward minimum wage. Absent from a jurisdiction: none is allowed. */
export interface TipCreditRule {
  readonly maximumHourlyMinor: number;
  readonly ruleId: string;
  readonly description?: string;
}

export interface LocalMinimumWageTier {
  /** Applies to employers with at least this many employees, up to the next tier. */
  readonly minimumEmployees: number;
  readonly schedule: readonly MinimumWageStep[];
}

/** A city's or county's general minimum wage, which applies to hours worked inside it. */
export interface LocalMinimumWage {
  /** e.g. "US-CA-SAN-FRANCISCO" */
  readonly code: string;
  readonly name: string;
  readonly jurisdictionId: string;
  readonly ruleId: string;
  /** One tier, or several in ascending order where the rate depends on employer size. */
  readonly tiers: readonly LocalMinimumWageTier[];
  /** Maximum tip credit, only where it differs from the jurisdiction's. */
  readonly tipCredit?: MinimumWageRule;
  /** Last date before the locality's next scheduled adjustment. */
  readonly ratesKnownThrough: string;
  readonly source: string;
}

/** A locality's rules for one pay run, with the employer-size tier chosen. */
export interface LocalWageRules {
  readonly code: string;
  readonly name: string;
  readonly minimumWage: MinimumWageRule;
  readonly tipCredit?: MinimumWageRule;
  readonly ratesKnownThrough: string;
}

export interface LocalWageConfig {
  /** Locality of entries that do not name their own. */
  readonly defaultCode?: string;
  readonly byCode: ReadonlyMap<string, LocalWageRules>;
}

export interface MealPeriodRule {
  /** Shortest off-duty gap between worked entries that counts as a meal period. Never rounded. */
  readonly minimumMealMinutes: number;
  /** First and, optionally, second meal period, in order. */
  readonly periods: readonly {
    /** Required when more than this is worked; must begin by the end of this many minutes of work. */
    readonly requiredAfterMinutes: number;
    /** May be waived by mutual consent when no more than this is worked in total. */
    readonly waivableUpToMinutes: number;
  }[];
  readonly ruleId: string;
}

export interface RestPeriodRule {
  /** No rest period is due in a day with less work than this. */
  readonly minimumWorkedMinutes: number;
  readonly ruleId: string;
}

export interface SplitShiftRule {
  /** An unpaid gap longer than this is not a bona fide meal period, so it splits the shift. */
  readonly maxMealMinutes: number;
  readonly ruleId: string;
}

export interface ReportingTimeRule {
  /** Bounds on the guaranteed half of the scheduled day. */
  readonly minimumMinutes: number;
  readonly maximumMinutes: number;
  /** Guaranteed when the employee must report a second time in a workday. */
  readonly secondReportMinutes: number;
  readonly ruleId: string;
}

/** Pay owed beyond wages for hours worked; each part is independent. */
export interface ShiftPremiumRules {
  readonly mealPeriod?: MealPeriodRule;
  readonly restPeriod?: RestPeriodRule;
  readonly splitShift?: SplitShiftRule;
  readonly reportingTime?: ReportingTimeRule;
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
  /**
   * Replace the jurisdiction's minimum wage, or null to disable the check. A locality's higher
   * rate still applies over a replacement; null turns both off.
   */
  readonly minimumWage?: MinimumWageRule | null;
  /** Replace the minimum salary for exempt employees, or null to disable the check. */
  readonly exemptSalary?: ExemptSalaryRule | null;
  /** Replace the flat-sum bonus overtime rule, or null to use the FLSA method. */
  readonly flatSumBonusOvertime?: FlatSumBonusOvertimeRule | null;
  /** Replace the tip credit rule (e.g. a city's own limit), or null to allow none. */
  readonly tipCredit?: TipCreditRule | null;
  /** Replace single break or shift premium rules, or null (one or all) to turn them off. */
  readonly shiftPremiums?: {
    readonly [K in keyof ShiftPremiumRules]?: ShiftPremiumRules[K] | null;
  } | null;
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
  readonly exemptSalary?: ExemptSalaryRule;
  /** Absent: flat-sum bonuses use the FLSA method, like production bonuses. */
  readonly flatSumBonusOvertime?: FlatSumBonusOvertimeRule;
  readonly shiftPremiums?: ShiftPremiumRules;
  readonly tipCredit?: TipCreditRule;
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
  readonly localWages?: LocalWageConfig;
  readonly workweek: WorkweekConfig;
  readonly holiday: HolidayPolicyConfig;
  readonly roundingMode: RoundingMode;
  readonly currency: string;
}

/**
 * Domain alias for PolicyConfig representing a complete jurisdiction + workweek + holiday rule set.
 */
export type PolicyRuleSet = PolicyConfig;
