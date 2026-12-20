import type {
  HolidayPolicyConfig,
  JurisdictionPolicy,
  PolicyConfig,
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
};

export const JURISDICTION_PRESETS: Readonly<Record<string, JurisdictionPolicy>> = {
  'US-FLSA': US_FLSA_JURISDICTION,
  'US-CA': US_CA_JURISDICTION,
  'US-NV': US_NV_JURISDICTION,
};

export const DEFAULT_HOLIDAY_POLICY: HolidayPolicyConfig = {
  holidayDates: [],
  unworkedHolidayCountsTowardOvertime: false,
  unworkedHolidayIncludedInRegularRate: false,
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
}): PolicyConfig {
  return {
    jurisdiction: params.jurisdiction,
    workweek: {
      ...DEFAULT_WORKWEEK_CONFIG,
      ...params.workweek,
    },
    holiday: {
      ...DEFAULT_HOLIDAY_POLICY,
      ...params.holiday,
    },
    roundingMode: params.roundingMode ?? 'HALF_EVEN',
    currency: params.currency ?? 'USD',
  };
}
