import type {
  AlternativeWorkweekConfig,
  HolidayPolicyConfig,
  JurisdictionPolicy,
  LocalWageConfig,
  PolicyConfig,
  PolicyRuleSet,
  ShiftPremiumRules,
  StateLocalOverrideHooks,
  WorkweekConfig,
} from '../value-objects/PolicyConfig.js';
import type { RoundingMode } from '../types.js';

export const US_FLSA_JURISDICTION: JurisdictionPolicy = {
  id: 'US-FLSA',
  name: 'US Federal FLSA Baseline (Illustrative)',
  dailyWindowMode: 'CALENDAR_WORKDAY',
  dailyOvertimeTiers: [],
  weeklyOvertimeThresholdMinutes: 2400, // 40h
  weeklyOvertimeMultiplier: '1.5',
  weeklyOvertimeRuleId: 'FLSA_WEEKLY_OT_40H',
  tipCredit: { ruleId: 'FLSA_TIP_CREDIT', maximumHourlyMinor: 512 },
  minimumWage: {
    ruleId: 'FLSA_MINIMUM_WAGE',
    schedule: [{ effectiveDate: '2009-07-24', hourlyMinor: 725 }],
    // No change is scheduled, so this date only makes sure the rate is confirmed every year.
    ratesKnownThrough: '2027-12-31',
    source: 'https://www.dol.gov/agencies/whd/minimum-wage/state',
  },
};

export const US_CA_JURISDICTION: JurisdictionPolicy = {
  id: 'US-CA',
  name: 'US California Hourly Overtime (Illustrative)',
  dailyWindowMode: 'CALENDAR_WORKDAY',
  dailyOvertimeTiers: [
    {
      afterMinutes: 480, // > 8h/day
      multiplier: '1.5',
      category: 'OVERTIME_DAILY',
      ruleId: 'CA_DAILY_OT_8H',
    },
    {
      afterMinutes: 720, // > 12h/day
      multiplier: '2.0',
      category: 'DOUBLE_TIME_DAILY',
      ruleId: 'CA_DAILY_DT_12H',
    },
  ],
  weeklyOvertimeThresholdMinutes: 2400, // 40h straight-time
  weeklyOvertimeMultiplier: '1.5',
  weeklyOvertimeRuleId: 'CA_WEEKLY_OT_40H',
  minimumWage: {
    ruleId: 'CA_STATE_MINIMUM_WAGE',
    schedule: [{ effectiveDate: '2025-01-01', hourlyMinor: 1650 }, { effectiveDate: '2026-01-01', hourlyMinor: 1690 }, { effectiveDate: '2027-01-01', hourlyMinor: 1740 }],
    ratesKnownThrough: '2027-12-31',
    source: 'https://www.dir.ca.gov/dlse/faq_minimumwage.htm',
  },
  flatSumBonusOvertime: {
    method: 'NON_OVERTIME_HOURS_FULL_MULTIPLIER',
    ruleId: 'CA_ALVARADO_FLAT_SUM_BONUS',
    description:
      'Alvarado v. Dart Container (Cal. 2018): flat-sum bonus divided by non-overtime hours, paid at the full OT multiplier',
  },
  shiftPremiums: {
    // Labor Code 226.7 and 512; Wage Orders sections 4(C), 5, 11 and 12
    mealPeriod: {
      ruleId: 'CA_MEAL_PERIOD_PREMIUM',
      minimumMealMinutes: 30,
      periods: [
        { requiredAfterMinutes: 300, waivableUpToMinutes: 360 },
        { requiredAfterMinutes: 600, waivableUpToMinutes: 720 },
      ],
    },
    restPeriod: { ruleId: 'CA_REST_PERIOD_PREMIUM', minimumWorkedMinutes: 210 },
    splitShift: { ruleId: 'CA_SPLIT_SHIFT_PREMIUM', maxMealMinutes: 60 },
    reportingTime: {
      ruleId: 'CA_REPORTING_TIME_PAY',
      minimumMinutes: 120,
      maximumMinutes: 240,
      secondReportMinutes: 120,
    },
  },
  consecutiveDayRule: {
    consecutiveDayNumber: 7,
    ruleId: 'CA_7TH_CONSECUTIVE_DAY',
    tiers: [
      {
        afterMinutes: 0, // first 8h on 7th consecutive day
        multiplier: '1.5',
        category: 'OVERTIME_7TH_DAY',
        ruleId: 'CA_7TH_DAY_OT_FIRST_8H',
      },
      {
        afterMinutes: 480, // > 8h on 7th consecutive day
        multiplier: '2.0',
        category: 'DOUBLE_TIME_7TH_DAY',
        ruleId: 'CA_7TH_DAY_DT_OVER_8H',
      },
    ],
    // Illustrative CA Labor Code §556 small-schedule exemption (<= 30h/wk AND <= 6h/day)
    exemptIfWeeklyMinutesAtMost: 1800,
    exemptIfMaxDailyMinutesAtMost: 360,
  },
};

export const US_NV_JURISDICTION: JurisdictionPolicy = {
  id: 'US-NV',
  name: 'US Nevada Rolling 24h & Wage-Threshold OT (Illustrative)',
  dailyWindowMode: 'ROLLING_24H',
  dailyOvertimeTiers: [
    {
      afterMinutes: 480, // > 8h in rolling 24-hour workday window
      multiplier: '1.5',
      category: 'OVERTIME_DAILY',
      ruleId: 'NV_ROLLING_24H_OT_8H',
    },
  ],
  dailyWageThreshold: {
    // Illustrative NV statutory minimum wage ($12.00/hr -> 1.5x = $18.00/hr threshold)
    minWageHourlyMinor: 1200,
    thresholdMultiplier: '1.5',
    ruleId: 'NV_WAGE_THRESHOLD_1_5X_MIN_WAGE',
  },
  weeklyOvertimeThresholdMinutes: 2400, // 40h
  weeklyOvertimeMultiplier: '1.5',
  weeklyOvertimeRuleId: 'NV_WEEKLY_OT_40H',
  minimumWage: {
    ruleId: 'NV_STATE_MINIMUM_WAGE',
    schedule: [{ effectiveDate: '2024-07-01', hourlyMinor: 1200 }],
    // No change is scheduled, so this date only makes sure the rate is confirmed every year.
    ratesKnownThrough: '2027-12-31',
    source: 'https://labor.nv.gov/uploadedFiles/labornvgov/content/Employer/26.06.29%20Annual%20Bulletin%20-%20Daily%20Overtime.pdf',
  },
};

export const US_AK_JURISDICTION: JurisdictionPolicy = {
  id: 'US-AK',
  name: 'US Alaska Daily 8h & Weekly 40h Overtime (Illustrative)',
  dailyWindowMode: 'CALENDAR_WORKDAY',
  dailyOvertimeTiers: [
    {
      afterMinutes: 480, // > 8h/day
      multiplier: '1.5',
      category: 'OVERTIME_DAILY',
      ruleId: 'AK_DAILY_OT_8H',
    },
  ],
  weeklyOvertimeThresholdMinutes: 2400, // 40h
  weeklyOvertimeMultiplier: '1.5',
  weeklyOvertimeRuleId: 'AK_WEEKLY_OT_40H',
  minimumWage: {
    ruleId: 'AK_STATE_MINIMUM_WAGE',
    schedule: [{ effectiveDate: '2025-07-01', hourlyMinor: 1300 }, { effectiveDate: '2026-07-01', hourlyMinor: 1400 }, { effectiveDate: '2027-07-01', hourlyMinor: 1500 }],
    ratesKnownThrough: '2027-12-31',
    source: 'https://labor.alaska.gov/lss/documents/Ballot_Measure_1_FAQ.pdf',
  },
};

export const US_CO_JURISDICTION: JurisdictionPolicy = {
  id: 'US-CO',
  name: 'US Colorado COMPS Daily 12h & Weekly 40h Overtime (Illustrative)',
  dailyWindowMode: 'CALENDAR_WORKDAY',
  dailyOvertimeTiers: [
    {
      afterMinutes: 720, // > 12h/day
      multiplier: '1.5',
      category: 'OVERTIME_DAILY',
      ruleId: 'CO_DAILY_OT_12H',
    },
  ],
  weeklyOvertimeThresholdMinutes: 2400, // 40h
  weeklyOvertimeMultiplier: '1.5',
  weeklyOvertimeRuleId: 'CO_WEEKLY_OT_40H',
  tipCredit: { ruleId: 'CO_TIP_CREDIT', maximumHourlyMinor: 302 },
  consecutiveHoursRule: {
    // COMPS Order Rule 4.1.1: OT over 12 consecutive hours regardless of workday boundaries,
    // excluding duty-free meal periods (illustratively bridged up to 60 minutes).
    afterMinutes: 720,
    multiplier: '1.5',
    category: 'OVERTIME_DAILY',
    ruleId: 'CO_CONSECUTIVE_12H_OT',
    breakToleranceMinutes: 60,
  },
  minimumWage: {
    ruleId: 'CO_STATE_MINIMUM_WAGE',
    schedule: [{ effectiveDate: '2025-01-01', hourlyMinor: 1481 }, { effectiveDate: '2026-01-01', hourlyMinor: 1516 }, { effectiveDate: '2027-01-01', hourlyMinor: 1571 }],
    ratesKnownThrough: '2027-12-31',
    source: 'https://cdle.colorado.gov/sites/g/files/lrnvjt4661/files/adopted_2027_pay_calc_order_7_ccr_1103-14_11.5.2026.pdf',
  },
};

export const PR_JURISDICTION: JurisdictionPolicy = {
  id: 'PR',
  name: 'Puerto Rico Daily 8h, Weekly 40h & Rest-Day Overtime (Illustrative)',
  dailyWindowMode: 'CALENDAR_WORKDAY',
  dailyOvertimeTiers: [
    {
      afterMinutes: 480, // > 8h/day
      multiplier: '1.5',
      category: 'OVERTIME_DAILY',
      ruleId: 'PR_DAILY_OT_8H',
    },
  ],
  weeklyOvertimeThresholdMinutes: 2400, // 40h
  weeklyOvertimeMultiplier: '1.5',
  weeklyOvertimeRuleId: 'PR_WEEKLY_OT_40H',
  tipCredit: { ruleId: 'PR_TIP_CREDIT', maximumHourlyMinor: 837 },
  minimumWage: {
    ruleId: 'PR_MINIMUM_WAGE',
    schedule: [{ effectiveDate: '2024-07-01', hourlyMinor: 1050 }],
    // No change is scheduled, so this date only makes sure the rate is confirmed every year.
    ratesKnownThrough: '2027-12-31',
    source: 'https://bvirtualogp.pr.gov/ogp/Bvirtual/leyesreferencia/PDF/2-ingles/47-2021.pdf',
  },
  consecutiveDayRule: {
    consecutiveDayNumber: 7,
    ruleId: 'PR_REST_DAY_7TH_CONSECUTIVE',
    tiers: [
      {
        afterMinutes: 0,
        multiplier: '1.5',
        category: 'OVERTIME_7TH_DAY',
        ruleId: 'PR_REST_DAY_OT_1_5X',
      },
    ],
  },
};

export const CA_4X10_ALTERNATIVE_WORKWEEK: AlternativeWorkweekConfig = {
  enabled: true,
  dailyStraightTimeLimitMinutes: 600, // 10h straight-time
  dailyDoubleTimeThresholdMinutes: 720, // > 12h double-time
  scheduledWorkdaysPerWeek: 4,
  unscheduledDayTiers: [
    {
      afterMinutes: 0, // first 8h on unscheduled workday
      multiplier: '1.5',
      category: 'OVERTIME_DAILY',
      ruleId: 'CA_ALT_WORKWEEK_UNSCHEDULED_DAY_OT_8H',
    },
    {
      afterMinutes: 480, // > 8h on unscheduled workday
      multiplier: '2.0',
      category: 'DOUBLE_TIME_DAILY',
      ruleId: 'CA_ALT_WORKWEEK_UNSCHEDULED_DAY_DT_OVER_8H',
    },
  ],
  ruleId: 'CA_ALT_WORKWEEK_4X10',
  description:
    'California approved 4/10 alternative workweek schedule (10h straight-time, >10h 1.5x, >12h 2.0x; unscheduled days 1.5x first 8h, 2.0x after 8h)',
};

export const NV_4X10_ALTERNATIVE_WORKWEEK: AlternativeWorkweekConfig = {
  enabled: true,
  dailyStraightTimeLimitMinutes: 600, // 10h straight-time under NRS 608.018(2)(b) mutual 4/10 agreement
  scheduledWorkdaysPerWeek: 4,
  ruleId: 'NV_ALT_WORKWEEK_4X10_AGREEMENT',
  description: 'Nevada mutual 4/10 schedule agreement opting out of 8h daily OT up to 10h/day',
};

export const JURISDICTION_PRESETS: Readonly<Record<string, JurisdictionPolicy>> = {
  'US-FLSA': US_FLSA_JURISDICTION,
  'US-CA': US_CA_JURISDICTION,
  'US-NV': US_NV_JURISDICTION,
  'US-AK': US_AK_JURISDICTION,
  'US-CO': US_CO_JURISDICTION,
  PR: PR_JURISDICTION,
};

function applyShiftPremiumOverrides(
  base: ShiftPremiumRules | undefined,
  overrides: StateLocalOverrideHooks['shiftPremiums'],
): ShiftPremiumRules | undefined {
  if (overrides === undefined) return base;
  if (overrides === null) return undefined;
  const pick = <T>(override: T | null | undefined, current: T | undefined): T | undefined =>
    override === null ? undefined : (override ?? current);
  return {
    mealPeriod: pick(overrides.mealPeriod, base?.mealPeriod),
    restPeriod: pick(overrides.restPeriod, base?.restPeriod),
    splitShift: pick(overrides.splitShift, base?.splitShift),
    reportingTime: pick(overrides.reportingTime, base?.reportingTime),
  };
}

export function applyJurisdictionOverrides(
  base: JurisdictionPolicy,
  overrides: StateLocalOverrideHooks,
): JurisdictionPolicy {
  const result: JurisdictionPolicy = {
    ...base,
    dailyWindowMode: overrides.dailyWindowMode ?? base.dailyWindowMode,
    dailyOvertimeTiers: overrides.dailyOvertimeTiers ?? base.dailyOvertimeTiers,
    dailyWageThreshold:
      overrides.dailyWageThreshold === null
        ? undefined
        : (overrides.dailyWageThreshold ?? base.dailyWageThreshold),
    weeklyOvertimeThresholdMinutes:
      overrides.weeklyOvertimeThresholdMinutes ?? base.weeklyOvertimeThresholdMinutes,
    weeklyOvertimeMultiplier:
      overrides.weeklyOvertimeMultiplier ?? base.weeklyOvertimeMultiplier,
    weeklyOvertimeRuleId: overrides.weeklyOvertimeRuleId ?? base.weeklyOvertimeRuleId,
    consecutiveDayRule:
      overrides.consecutiveDayRule === null
        ? undefined
        : (overrides.consecutiveDayRule ?? base.consecutiveDayRule),
    consecutiveHoursRule:
      overrides.consecutiveHoursRule === null
        ? undefined
        : (overrides.consecutiveHoursRule ?? base.consecutiveHoursRule),
    minimumWage:
      overrides.minimumWage === null
        ? undefined
        : (overrides.minimumWage ?? base.minimumWage),
    flatSumBonusOvertime:
      overrides.flatSumBonusOvertime === null
        ? undefined
        : (overrides.flatSumBonusOvertime ?? base.flatSumBonusOvertime),
    tipCredit: overrides.tipCredit === null ? undefined : (overrides.tipCredit ?? base.tipCredit),
    shiftPremiums: applyShiftPremiumOverrides(base.shiftPremiums, overrides.shiftPremiums),
    alternativeWorkweek:
      overrides.alternativeWorkweek === null
        ? undefined
        : (overrides.alternativeWorkweek ?? base.alternativeWorkweek),
    employerCoverage:
      overrides.employerCoverage === null
        ? undefined
        : (overrides.employerCoverage ?? base.employerCoverage),
    appliedOverrides: [...(base.appliedOverrides ?? []), overrides.overrideId],
  };
  return result;
}

export function withAlternativeWorkweek(
  base: JurisdictionPolicy,
  config: AlternativeWorkweekConfig,
): JurisdictionPolicy {
  return applyJurisdictionOverrides(base, {
    overrideId: config.ruleId,
    description: config.description,
    alternativeWorkweek: config,
  });
}

export function withMidnightResetToggle(
  base: JurisdictionPolicy,
  useMidnightReset: boolean,
): JurisdictionPolicy {
  return applyJurisdictionOverrides(base, {
    overrideId: useMidnightReset ? 'WORKDAY_MIDNIGHT_RESET_ENABLED' : 'WORKDAY_ROLLING_24H_ENABLED',
    dailyWindowMode: useMidnightReset ? 'CALENDAR_WORKDAY' : 'ROLLING_24H',
  });
}

export const DEFAULT_HOLIDAY_POLICY: HolidayPolicyConfig = {
  holidayDates: [],
  unworkedHolidayCountsTowardOvertime: false,
  unworkedHolidayIncludedInRegularRate: false,
  ptoCountsTowardOvertime: false,
  workedHolidayMultiplier: '1.5',
  creditMode: 'NON_PYRAMIDING',
};

export const DEFAULT_WORKWEEK_CONFIG: WorkweekConfig = {
  startDayOfWeek: 1, // Monday
  startHourLocal: 0,
  timezone: 'America/Los_Angeles',
};

export function createPolicyConfig(params: {
  jurisdiction: JurisdictionPolicy;
  workweek?: Partial<WorkweekConfig>;
  holiday?: Partial<HolidayPolicyConfig>;
  roundingMode?: RoundingMode;
  currency?: string;
  overrides?: StateLocalOverrideHooks;
  localWages?: LocalWageConfig;
}): PolicyConfig {
  const effectiveJurisdiction = params.overrides
    ? applyJurisdictionOverrides(params.jurisdiction, params.overrides)
    : params.jurisdiction;

  let effectiveCreditMode = params.holiday?.creditMode ?? DEFAULT_HOLIDAY_POLICY.creditMode;
  if (
    params.holiday?.creditMode === undefined &&
    params.holiday?.creditTowardOvertime !== undefined
  ) {
    effectiveCreditMode = params.holiday.creditTowardOvertime ? 'OFFSET_WEEKLY_OT' : 'STACK';
  }

  // A stated tip credit rule is deliberate, so it replaces the localities' own limits too.
  const localWages =
    params.localWages && params.overrides?.tipCredit !== undefined
      ? {
          ...params.localWages,
          byCode: new Map(
            [...params.localWages.byCode].map(([code, rules]) => [code, { ...rules, tipCredit: undefined }]),
          ),
        }
      : params.localWages;

  return {
    jurisdiction: effectiveJurisdiction,
    ...(localWages ? { localWages } : {}),
    workweek: {
      ...DEFAULT_WORKWEEK_CONFIG,
      ...params.workweek,
    },
    holiday: {
      ...DEFAULT_HOLIDAY_POLICY,
      ...params.holiday,
      creditMode: effectiveCreditMode,
    },
    roundingMode: params.roundingMode ?? 'HALF_EVEN',
    currency: params.currency ?? 'USD',
  };
}

export const createPolicyRuleSet: typeof createPolicyConfig = createPolicyConfig;
export type { PolicyRuleSet };
