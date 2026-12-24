import { z } from 'zod';

export const MAX_BATCH_SIZE = 100;

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const DECIMAL_STRING_REGEX = /^-?\d+(\.\d+)?$/;

export const PayCategorySchema = z.enum([
  'REGULAR',
  'OVERTIME_DAILY',
  'DOUBLE_TIME_DAILY',
  'OVERTIME_WEEKLY',
  'OVERTIME_7TH_DAY',
  'DOUBLE_TIME_7TH_DAY',
  'HOLIDAY_UNWORKED',
  'HOLIDAY_WORKED',
  'HOLIDAY_CREDIT_OFFSET',
  'PTO',
  'NONDISCRETIONARY_BONUS',
  'BONUS_OVERTIME_TRUE_UP',
  'MEAL_PERIOD_PREMIUM',
  'REST_PERIOD_PREMIUM',
  'SPLIT_SHIFT_PREMIUM',
  'REPORTING_TIME_PAY',
  'BONUS_PREMIUM_TRUE_UP',
  'SHIFT_DIFFERENTIAL',
  'COMMISSION',
  'PIECE_RATE',
  'SERVICE_CHARGE',
  'TIPS',
  'EARNINGS_OVERTIME_TRUE_UP',
  'EARNINGS_PREMIUM_TRUE_UP',
  'SALARY',
  'SALARY_DEDUCTION',
]);

export const SalaryExemptionSchema = z.enum([
  'NONE',
  'EXECUTIVE',
  'ADMINISTRATIVE',
  'PROFESSIONAL',
  'COMPUTER',
  'DOCTOR_OR_LAWYER',
  'TEACHER',
  'OUTSIDE_SALES',
]);

export const RoundingModeSchema = z.enum(['HALF_EVEN', 'HALF_UP']);
export const DailyWindowModeSchema = z.enum(['CALENDAR_WORKDAY', 'ROLLING_24H']);
export const HolidayCreditModeSchema = z.enum(['NON_PYRAMIDING', 'OFFSET_WEEKLY_OT', 'STACK']);
export const WorkIntervalKindSchema = z.enum(['WORKED', 'UNWORKED_HOLIDAY', 'PTO']);

export const PayPeriodSchema = z.object({
  startDate: z.string().regex(ISO_DATE_REGEX, 'Must be YYYY-MM-DD'),
  endDate: z.string().regex(ISO_DATE_REGEX, 'Must be YYYY-MM-DD'),
});

export const RateSchema = z.object({
  code: z.string().min(1).optional(),
  rateMinor: z.number().int().nonnegative(),
  isPrimary: z.boolean().optional(),
});

export const SalarySchema = z.object({
  amountMinor: z.number().int().positive().optional().describe('Salary for one full pay period. Give this or annualMinor.'),
  annualMinor: z.number().int().positive().optional().describe('Salary for a year, divided by 52, 26, 24 or 12 pay periods.'),
  payFrequency: z
    .enum(['WEEKLY', 'BIWEEKLY', 'SEMI_MONTHLY', 'MONTHLY'])
    .describe('Must fit the length of payPeriod.'),
  exemption: SalaryExemptionSchema.describe(
    'NONE: the employee earns overtime on top of the salary. Otherwise the overtime exemption the employer has determined applies; the salary is checked against the jurisdiction minimum, but job duties are not checked.',
  ),
  weeklyMinutes: z
    .number()
    .int()
    .positive()
    .max(10080)
    .optional()
    .describe('Agreed hours a week the salary covers, in minutes (default 2400). At most 2400 with exemption NONE.'),
  scheduledDaysOfWeek: z
    .array(z.number().int().min(1).max(7))
    .min(1)
    .max(7)
    .optional()
    .describe('Weekdays normally worked, 1 = Monday to 7 = Sunday (default Monday to Friday).'),
  employedFrom: z.string().regex(ISO_DATE_REGEX, 'Must be YYYY-MM-DD').optional().describe('First day employed. The salary is prorated if it falls in payPeriod.'),
  employedThrough: z.string().regex(ISO_DATE_REGEX, 'Must be YYYY-MM-DD').optional().describe('Last day employed. The salary is prorated if it falls in payPeriod.'),
  unpaidAbsences: z
    .array(
      z.object({
        date: z.string().regex(ISO_DATE_REGEX, 'Must be YYYY-MM-DD'),
        minutes: z.number().int().positive().optional().describe('Leave out for the whole workday.'),
        reason: z
          .enum(['PERSONAL', 'SICKNESS', 'DISCIPLINARY_SUSPENSION', 'FAMILY_MEDICAL_LEAVE', 'NO_WORK_ALL_WEEK'])
          .optional()
          .describe('Required for exempt employees, whose salary may be reduced only as 29 CFR 541.602(b) allows.'),
      }),
    )
    .optional()
    .describe('Time off deducted from the salary. A date in the 7 days before payPeriod.startDate describes a shared workweek and is not deducted again.'),
});

export const TimeEntrySchema = z.object({
  id: z.string().min(1),
  startUtc: z.string().min(1),
  endUtc: z.string().min(1),
  timezone: z.string().min(1).optional(),
  kind: WorkIntervalKindSchema,
  rateCode: z.string().min(1).optional(),
  rateMinor: z.number().int().nonnegative().optional(),
  paidByOutput: z
    .boolean()
    .optional()
    .describe(
      'These hours are paid by piece rate or commission, not by the hour. Give the pay in additionalEarnings; it must cover minimum wage for them over the workweek.',
    ),
  tipCreditMinor: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('Tip credit per hour taken toward minimum wage. The rate is then the cash wage, and the week\'s tips must cover the credit.'),
  localityCode: z
    .string()
    .min(1)
    .nullable()
    .optional()
    .describe("City or county worked in, instead of the pay run's localityCode; null for none."),
});

export const AdditionalEarningSchema = z.object({
  id: z.string().min(1),
  type: z
    .enum(['SHIFT_DIFFERENTIAL', 'COMMISSION', 'PIECE_RATE', 'SERVICE_CHARGE', 'TIPS', 'CASH_TIPS'])
    .describe(
      'All but tips raise the regular rate and so overtime. TIPS are paid out through payroll; CASH_TIPS were kept by the employee and are only reported. SERVICE_CHARGE is a mandatory charge passed on to the employee, which is wages.',
    ),
  amountMinor: z.number().int().positive().optional().describe('Amount. Give it with earnedOn, or with paidOn and earnedWorkweekKeys.'),
  earnedOn: z
    .string()
    .regex(ISO_DATE_REGEX, 'Must be YYYY-MM-DD')
    .optional()
    .describe('Date earned, or any date in the workweek it was earned in. A date in the 7 days before payPeriod.startDate is counted in a shared workweek but not paid again.'),
  paidOn: z.string().regex(ISO_DATE_REGEX, 'Must be YYYY-MM-DD').optional().describe('With earnedWorkweekKeys: date paid, in payPeriod.'),
  earnedWorkweekKeys: z
    .array(z.string().regex(ISO_DATE_REGEX, 'Must be YYYY-MM-DD'))
    .min(1)
    .optional()
    .describe('Workweeks a deferred or multi-week amount was earned over (29 CFR 778.119-.120). Supply earlier weeks in priorWorkweeks.'),
  allocation: z.enum(['EQUAL_PER_WEEK', 'EQUAL_PER_HOUR']).optional().describe('With earnedWorkweekKeys. Default EQUAL_PER_WEEK.'),
  hourlyMinor: z.number().int().positive().optional().describe('SHIFT_DIFFERENTIAL only: extra pay per hour on entryIds.'),
  entryIds: z.array(z.string().min(1)).min(1).optional().describe('Worked entries hourlyMinor applies to.'),
  description: z.string().optional(),
});

export const BonusSchema = z.object({
  id: z.string().min(1),
  amountMinor: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('Bonus amount. Required unless bonusType is PERCENT_OF_TOTAL_EARNINGS, where it must be left out.'),
  bonusType: z
    .enum(['FLAT_SUM', 'PRODUCTION', 'PERCENT_OF_TOTAL_EARNINGS'])
    .describe(
      'FLAT_SUM: fixed amount (attendance, safety, retention). PRODUCTION: varies with output or earnings. Only changes the result where the jurisdiction has a flat-sum rule (US-CA). PERCENT_OF_TOTAL_EARNINGS: percentOfEarnings of each earned week\'s straight-time and overtime earnings, computed by the engine; owes no overtime true-up (29 CFR 778.210).',
    ),
  percentOfEarnings: z
    .string()
    .regex(DECIMAL_STRING_REGEX, 'Must be a decimal string')
    .optional()
    .describe('PERCENT_OF_TOTAL_EARNINGS only: the percentage, e.g. "10" for 10%.'),
  paidOn: z.string().regex(ISO_DATE_REGEX, 'Must be YYYY-MM-DD').describe('Date the bonus is paid; must fall in payPeriod.'),
  earnedWorkweekKeys: z
    .array(z.string().regex(ISO_DATE_REGEX, 'Must be YYYY-MM-DD'))
    .min(1)
    .describe(
      'Workweeks (local start date of each workweek) the bonus was earned over. Weeks outside this pay run must be supplied in priorWorkweeks.',
    ),
  allocation: z
    .enum(['EQUAL_PER_WEEK', 'EQUAL_PER_HOUR'])
    .optional()
    .describe(
      'How the bonus is spread over its workweeks (29 CFR 778.209(b)). Default EQUAL_PER_WEEK. Not used for PERCENT_OF_TOTAL_EARNINGS.',
    ),
  description: z.string().optional(),
});

export const WorkweekHoursSchema = z.object({
  workweekKey: z.string().regex(ISO_DATE_REGEX, 'Must be YYYY-MM-DD'),
  workedMinutes: z.number().int().nonnegative(),
  overtime: z.array(
    z.object({
      multiplier: z.string().regex(DECIMAL_STRING_REGEX, 'Must be a decimal string'),
      minutes: z.number().int().nonnegative(),
      creditableMinutes: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe('Of these minutes, those a worked-holiday premium may be credited against (OFFSET_WEEKLY_OT).'),
    }),
  ),
  totalEarningsMinor: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      'Straight-time and overtime earnings of the week, the base of a PERCENT_OF_TOTAL_EARNINGS bonus. Required on a prior week such a bonus was earned in.',
    ),
  unusedHolidayCreditMinor: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('Worked-holiday premium (OFFSET_WEEKLY_OT) not yet credited against overtime in the week.'),
  premiumPayMinutes: z
    .number()
    .nonnegative()
    .optional()
    .describe('Meal, rest and reporting-time premium hours of the week, in minutes.'),
  premiumPayMinor: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('Paid for premiumPayMinutes. A later bonus earned in the week raises it.'),
});

export const FlatSumBonusOvertimeSchema = z.object({
  method: z.literal('NON_OVERTIME_HOURS_FULL_MULTIPLIER'),
  ruleId: z.string().min(1),
  description: z.string().optional(),
});

export const TipCreditRuleSchema = z.object({
  maximumHourlyMinor: z.number().int().nonnegative(),
  ruleId: z.string().min(1),
  description: z.string().optional(),
});

export const MealPeriodRuleSchema = z.object({
  minimumMealMinutes: z.number().int().positive(),
  periods: z
    .array(
      z.object({
        requiredAfterMinutes: z.number().int().positive(),
        waivableUpToMinutes: z.number().int().nonnegative(),
      }),
    )
    .min(1)
    .max(2),
  ruleId: z.string().min(1),
});

export const RestPeriodRuleSchema = z.object({
  minimumWorkedMinutes: z.number().int().nonnegative(),
  ruleId: z.string().min(1),
});

export const SplitShiftRuleSchema = z.object({
  maxMealMinutes: z.number().int().nonnegative(),
  ruleId: z.string().min(1),
});

export const ReportingTimeRuleSchema = z.object({
  minimumMinutes: z.number().int().nonnegative(),
  maximumMinutes: z.number().int().positive(),
  secondReportMinutes: z.number().int().nonnegative(),
  ruleId: z.string().min(1),
});

export const ShiftPremiumRulesSchema = z.object({
  mealPeriod: MealPeriodRuleSchema.optional(),
  restPeriod: RestPeriodRuleSchema.optional(),
  splitShift: SplitShiftRuleSchema.optional(),
  reportingTime: ReportingTimeRuleSchema.optional(),
});

export const WorkdaySchema = z.object({
  date: z
    .string()
    .regex(ISO_DATE_REGEX, 'Must be YYYY-MM-DD')
    .describe('Local date. A shift that runs past midnight belongs to the date it began.'),
  mealPeriod: z
    .enum(['PROVIDED', 'NOT_PROVIDED'])
    .optional()
    .describe(
      'Leave out to judge meal periods from the gaps between worked entries. PROVIDED: provided although the entries do not show it (skipped by choice, on-duty meal agreement). NOT_PROVIDED: a recorded meal was not a real one.',
    ),
  waivedMealPeriods: z
    .array(z.enum(['FIRST', 'SECOND']))
    .optional()
    .describe('Waived by mutual consent. California: FIRST up to 6h worked, SECOND up to 12h.'),
  missedRestPeriod: z
    .boolean()
    .optional()
    .describe('A required rest period was not provided. Never inferred from entries.'),
  scheduledMinutes: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('The employee reported for a shift scheduled this long. Leave out if they did not report.'),
  secondReportEntryIds: z
    .array(z.string().min(1))
    .optional()
    .describe('Entries worked on a required second report that day; empty if no work was given.'),
  reportingTimeExempt: z.boolean().optional().describe('No reporting time pay is due (e.g. utility failure, employee left by choice).'),
  splitShiftExempt: z.boolean().optional().describe("Unpaid gaps were the employee's choice, or the employee lives at the workplace."),
});

export const OvertimeTierSchema = z.object({
  afterMinutes: z.number().int().nonnegative(),
  multiplier: z.string().regex(DECIMAL_STRING_REGEX, 'Must be a decimal string'),
  category: PayCategorySchema,
  ruleId: z.string().min(1),
});

export const DailyWageThresholdSchema = z.object({
  minWageHourlyMinor: z.number().int().nonnegative(),
  thresholdMultiplier: z.string().regex(DECIMAL_STRING_REGEX),
  ruleId: z.string().min(1),
});

export const ConsecutiveDayRuleSchema = z.object({
  consecutiveDayNumber: z.number().int().min(2).max(7),
  tiers: z.array(OvertimeTierSchema).min(1),
  exemptIfWeeklyMinutesAtMost: z.number().int().nonnegative().optional(),
  exemptIfMaxDailyMinutesAtMost: z.number().int().nonnegative().optional(),
  ruleId: z.string().min(1),
});

export const ConsecutiveHoursRuleSchema = z.object({
  afterMinutes: z.number().int().positive(),
  multiplier: z.string().regex(DECIMAL_STRING_REGEX),
  category: PayCategorySchema,
  ruleId: z.string().min(1),
  breakToleranceMinutes: z.number().int().nonnegative(),
});

export const MinimumWageRuleSchema = z.object({
  schedule: z
    .array(
      z.object({
        effectiveDate: z.string().regex(ISO_DATE_REGEX),
        hourlyMinor: z.number().int().nonnegative(),
      }),
    )
    .min(1),
  ruleId: z.string().min(1),
  description: z.string().optional(),
});

const WeeklySalaryScheduleSchema = z
  .array(
    z.object({
      effectiveDate: z.string().regex(ISO_DATE_REGEX),
      weeklyMinor: z.number().nonnegative().describe('A fraction where the law sets an annual amount.'),
    }),
  )
  .min(1);

export const ExemptSalaryRuleSchema = z.object({
  ruleId: z.string().min(1),
  schedule: WeeklySalaryScheduleSchema,
  computerSchedule: WeeklySalaryScheduleSchema.optional().describe('Used for the COMPUTER exemption instead of schedule.'),
  notRequiredFor: z
    .array(SalaryExemptionSchema)
    .optional()
    .describe('Exemptions with no salary requirement.'),
  mustCoverMinimumWage: z
    .boolean()
    .optional()
    .describe('The weekly salary must also cover minimum wage for every hour worked.'),
  description: z.string().optional(),
});

export const LocalMinimumWageSchema = z.object({
  code: z.string(),
  name: z.string(),
  jurisdictionId: z.string(),
  ruleId: z.string(),
  tiers: z
    .array(z.object({ minimumEmployees: z.number().int(), schedule: MinimumWageRuleSchema.shape.schedule }))
    .describe('More than one where the rate depends on employerSize.'),
  tipCredit: MinimumWageRuleSchema.optional().describe("Maximum tip credit, where it differs from the jurisdiction's."),
  ratesKnownThrough: z.string().describe('Last date before the next scheduled adjustment.'),
  source: z.string(),
});

export const AlternativeWorkweekSchema = z.object({
  enabled: z.boolean(),
  dailyStraightTimeLimitMinutes: z.number().int().positive(),
  dailyDoubleTimeThresholdMinutes: z.number().int().positive().optional(),
  scheduledWorkdaysPerWeek: z.number().int().min(1).max(7).optional(),
  scheduledDaysOfWeek: z.array(z.number().int().min(1).max(7)).min(1).max(7).optional(),
  unscheduledDayTiers: z.array(OvertimeTierSchema).min(1).optional(),
  ruleId: z.string().min(1),
  description: z.string().optional(),
});

export const EmployerCoverageOverrideSchema = z.object({
  employeeCount: z.number().int().nonnegative().optional(),
  minEmployeesForDailyOvertime: z.number().int().positive().optional(),
  nonCoveredExemptFromDailyOvertime: z.boolean().optional(),
  weeklyOvertimeThresholdOverrideMinutes: z.number().int().positive().optional(),
  ruleId: z.string().min(1),
  description: z.string().optional(),
});

export const PolicyOverridesSchema = z.object({
  overrideId: z.string().min(1),
  description: z.string().optional(),
  dailyWindowMode: DailyWindowModeSchema.optional(),
  dailyOvertimeTiers: z.array(OvertimeTierSchema).optional(),
  dailyWageThreshold: DailyWageThresholdSchema.nullable().optional(),
  weeklyOvertimeThresholdMinutes: z.number().int().positive().optional(),
  weeklyOvertimeMultiplier: z.string().regex(DECIMAL_STRING_REGEX).optional(),
  weeklyOvertimeRuleId: z.string().min(1).optional(),
  consecutiveDayRule: ConsecutiveDayRuleSchema.nullable().optional(),
  consecutiveHoursRule: ConsecutiveHoursRuleSchema.nullable().optional(),
  alternativeWorkweek: AlternativeWorkweekSchema.nullable().optional(),
  employerCoverage: EmployerCoverageOverrideSchema.nullable().optional(),
  minimumWage: MinimumWageRuleSchema.nullable()
    .optional()
    .describe(
      'Replace the jurisdiction minimum wage (e.g. for a locality that is not listed), or null to disable the check. The rate of a localityCode still applies where it is higher.',
    ),
  exemptSalary: ExemptSalaryRuleSchema.nullable()
    .optional()
    .describe('Replace the minimum salary for exempt employees, or null to disable the check.'),
  flatSumBonusOvertime: FlatSumBonusOvertimeSchema.nullable()
    .optional()
    .describe('Replace the flat-sum bonus overtime rule, or null to use the FLSA method.'),
  tipCredit: TipCreditRuleSchema.nullable()
    .optional()
    .describe("Replace the tip credit rule (e.g. a city's own limit), or null to allow none."),
  shiftPremiums: z
    .object({
      mealPeriod: MealPeriodRuleSchema.nullable().optional(),
      restPeriod: RestPeriodRuleSchema.nullable().optional(),
      splitShift: SplitShiftRuleSchema.nullable().optional(),
      reportingTime: ReportingTimeRuleSchema.nullable().optional(),
    })
    .nullable()
    .optional()
    .describe('Replace single break or shift premium rules; null turns one, or all, off.'),
});

export const WorkweekConfigSchema = z.object({
  startDayOfWeek: z.number().int().min(1).max(7).optional(),
  startHourLocal: z.number().int().min(0).max(23).optional(),
  timezone: z.string().min(1).optional(),
});

export const HolidayPolicySchema = z.object({
  holidayDates: z.array(z.string().regex(ISO_DATE_REGEX)).optional(),
  unworkedHolidayCountsTowardOvertime: z.boolean().optional(),
  unworkedHolidayIncludedInRegularRate: z.boolean().optional(),
  ptoCountsTowardOvertime: z.boolean().optional(),
  workedHolidayMultiplier: z.string().regex(DECIMAL_STRING_REGEX).optional(),
  creditMode: HolidayCreditModeSchema.optional(),
  creditTowardOvertime: z.boolean().optional(),
  creditAgainstDailyOvertime: z.boolean().optional(),
  creditAgainstSeventhDayOvertime: z.boolean().optional(),
});

export const CalculatePayrunRequestSchema = z
  .object({
    timecardId: z.string().min(1).optional(),
    employeeId: z.string().min(1),
    payPeriod: PayPeriodSchema,
    timezone: z.string().min(1),
    currency: z.string().length(3).optional(),
    roundingMode: RoundingModeSchema.optional(),
    baseRateMinor: z.number().int().nonnegative().optional(),
    baseRateDecimal: z.string().regex(DECIMAL_STRING_REGEX).optional(),
    rates: z.array(RateSchema).min(1).optional(),
    salary: SalarySchema.optional().describe('Pay by salary, instead of baseRateMinor, baseRateDecimal or rates. entries may then be empty.'),
    jurisdictionCode: z.string().min(1),
    localityCode: z
      .string()
      .min(1)
      .optional()
      .describe(
        'City or county the work was done in, e.g. "US-CA-SAN-FRANCISCO" (GET /rules lists them). Its minimum wage applies where it is higher. Entries may name their own.',
      ),
    employerSize: z
      .number()
      .int()
      .positive()
      .optional()
      .describe('Total number of employees. Required where the local minimum wage depends on employer size.'),
    policyOverrides: PolicyOverridesSchema.optional(),
    workweek: WorkweekConfigSchema.optional(),
    holiday: HolidayPolicySchema.optional(),
    entries: z.array(TimeEntrySchema),
    priorPeriodEntries: z
      .array(TimeEntrySchema)
      .optional()
      .describe(
        'Prior-period entries in a workweek shared with this pay period (starting within 7 days before payPeriod.startDate). Counted toward overtime thresholds and the regular rate but not paid again.',
      ),
    maxIntervalMinutes: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        'Longest single entry accepted, in minutes (default 1440 = 24h). Longer entries are rejected as likely missed clock-outs.',
      ),
    bonuses: z
      .array(BonusSchema)
      .optional()
      .describe(
        'Nondiscretionary bonuses paid in this pay run. Each is included in the regular rate of the workweeks it was earned in, and the extra overtime it creates is paid as BONUS_OVERTIME_TRUE_UP lines.',
      ),
    priorWorkweeks: z
      .array(WorkweekHoursSchema)
      .optional()
      .describe(
        "Hours of earlier workweeks a bonus was earned in, for the overtime true-up. Pass back the workweekHours of the pay runs that covered those weeks (the latest run for a week split across two pay periods). A server that keeps history fills in weeks left out here from saved pay runs; a week given here is used instead of the saved one.",
      ),
    additionalEarnings: z
      .array(AdditionalEarningSchema)
      .optional()
      .describe(
        'Shift differentials, commissions, piece rates, service charges and tips. The overtime they add is paid as EARNINGS_OVERTIME_TRUE_UP lines.',
      ),
    workdays: z
      .array(WorkdaySchema)
      .optional()
      .describe(
        'What time entries cannot show about a workday, for US-CA meal, rest, split-shift and reporting-time premiums. Rejected where the jurisdiction has no such premiums.',
      ),
  })
  .refine(
    (data) =>
      data.baseRateMinor !== undefined ||
      data.baseRateDecimal !== undefined ||
      (data.rates !== undefined && data.rates.length > 0) ||
      data.salary !== undefined,
    {
      message: 'One of baseRateMinor, baseRateDecimal, rates, or salary must be provided',
      path: ['baseRateMinor'],
    },
  );

export const BatchPayrunRequestSchema = z.object({
  items: z.array(z.record(z.string(), z.unknown())).min(1).max(MAX_BATCH_SIZE),
});

export const DiffPayrunRequestSchema = z.object({
  previousPayload: CalculatePayrunRequestSchema,
  updatedPayload: CalculatePayrunRequestSchema,
});

// ---- Response Schemas ----

export const MoneyJSONSchema = z.object({
  minorUnits: z.number().int(),
  currency: z.string(),
  formatted: z.string(),
});

export const CategoryTotalSchema = z.object({
  minutes: z.number(),
  amountMinor: z.number().int(),
});

export const PayLedgerEntrySchema = z.object({
  entryId: z.string(),
  payLineId: z.string(),
  category: PayCategorySchema,
  workweekKey: z.string(),
  localDate: z.string(),
  minutes: z.number(),
  hours: z.string(),
  baseRateMinor: z.number().int(),
  multiplier: z.string(),
  amountMinor: z.number().int(),
  creditAppliedMinor: z.number().int(),
  ruleId: z.string(),
});

export const PayLedgerSchema = z.object({
  currency: z.string(),
  entries: z.array(PayLedgerEntrySchema),
  totalAmountMinor: z.number().int(),
  totalCreditsAppliedMinor: z.number().int(),
});

export const PayLineResponseSchema = z.object({
  id: z.string(),
  category: z.string(),
  workweekKey: z.string(),
  localDate: z.string(),
  minutes: z.number(),
  baseRate: MoneyJSONSchema,
  multiplier: z.string(),
  amount: MoneyJSONSchema,
  ruleId: z.string(),
});

export const AuditEntrySchema = z.object({
  sequence: z.number().int(),
  ruleId: z.string(),
  category: z.string(),
  payLineId: z.string().optional(),
  workweekKey: z.string().optional(),
  localDate: z.string().optional(),
  minutes: z.number().optional(),
  hours: z.string().optional(),
  rateMinor: z.number().int().optional(),
  multiplier: z.string().optional(),
  amountMinor: z.number().int().optional(),
  creditAppliedMinor: z.number().int().optional(),
  explanation: z.string(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const PayrunCalculationResponseSchema = z.object({
  statementId: z.string(),
  timecardId: z.string(),
  employeeId: z.string(),
  jurisdictionId: z.string(),
  payPeriod: PayPeriodSchema,
  currency: z.string(),
  grossPay: MoneyJSONSchema,
  totalWorkedMinutes: z.number(),
  totalUnworkedHolidayMinutes: z.number(),
  totalPtoMinutes: z.number(),
  totalsByCategory: z.record(z.string(), CategoryTotalSchema),
  ledger: PayLedgerSchema,
  lines: z.array(PayLineResponseSchema),
  workweekHours: z
    .array(WorkweekHoursSchema)
    .describe('Worked and overtime minutes per workweek. Store to pass back as priorWorkweeks.'),
  revisedPriorWorkweeks: z
    .array(WorkweekHoursSchema)
    .describe(
      'Prior workweeks this pay run changed (bonus true-ups added to earnings, holiday credit used). Store these in place of the earlier records.',
    ),
  loadedPriorWorkweeks: z
    .array(WorkweekHoursSchema)
    .optional()
    .describe('Prior workweeks the server filled in from saved pay runs. Present only if it keeps history.'),
  auditTrail: z.array(AuditEntrySchema),
});

export const FieldErrorSchema = z.object({
  path: z.string(),
  message: z.string(),
  code: z.string().optional(),
});

export const BatchItemResultSchema = z.object({
  index: z.number().int(),
  employeeId: z.string(),
  status: z.enum(['ok', 'error']),
  result: PayrunCalculationResponseSchema.optional(),
  error: z
    .object({
      code: z.string(),
      message: z.string(),
      errors: z.array(FieldErrorSchema).optional(),
    })
    .optional(),
});

export const BatchPayrunResponseSchema = z.object({
  results: z.array(BatchItemResultSchema),
  summary: z.object({
    totalCount: z.number().int(),
    succeededCount: z.number().int(),
    failedCount: z.number().int(),
    totalGrossPayMinor: z.number().int(),
    totalWorkedMinutes: z.number(),
    totalUnworkedHolidayMinutes: z.number(),
    totalPtoMinutes: z.number(),
    totalsByCategory: z.record(z.string(), CategoryTotalSchema),
  }),
});

export const BucketDeltaSchema = z.object({
  category: z.string(),
  beforeMinutes: z.number(),
  afterMinutes: z.number(),
  deltaMinutes: z.number(),
  deltaHours: z.number(),
  beforeAmountMinor: z.number().int(),
  afterAmountMinor: z.number().int(),
  deltaAmountMinor: z.number().int(),
});

export const PolicyDecisionDiffEntrySchema = z.object({
  change: z.enum(['ADDED', 'REMOVED', 'CHANGED']),
  ruleId: z.string(),
  workweekKey: z.string().optional(),
  localDate: z.string().optional(),
  beforeExplanation: z.string().optional(),
  afterExplanation: z.string().optional(),
});

export const DiffPayrunResponseSchema = z.object({
  beforeStatementId: z.string(),
  afterStatementId: z.string(),
  timecardId: z.string(),
  employeeId: z.string(),
  currency: z.string(),
  hasChanges: z.boolean(),
  grossPayDeltaMinor: z.number().int(),
  workedMinutesDelta: z.number(),
  workedHoursDelta: z.number(),
  bucketDeltas: z.array(BucketDeltaSchema),
  policyDecisionDiff: z.array(PolicyDecisionDiffEntrySchema),
  beforeGrossPay: MoneyJSONSchema,
  afterGrossPay: MoneyJSONSchema,
});

export const HealthResponseSchema = z.object({
  status: z.literal('ok'),
  engineVersion: z.string(),
  ruleVersions: z.record(z.string(), z.string()),
});

export const RuleCatalogEntrySchema = z.object({
  id: z.string(),
  version: z.string(),
  name: z.string(),
  dailyWindowMode: DailyWindowModeSchema,
  dailyOvertimeTiers: z.array(OvertimeTierSchema),
  dailyWageThreshold: DailyWageThresholdSchema.optional(),
  weeklyOvertimeThresholdMinutes: z.number().int(),
  weeklyOvertimeMultiplier: z.string(),
  weeklyOvertimeRuleId: z.string(),
  consecutiveDayRule: ConsecutiveDayRuleSchema.optional(),
  consecutiveHoursRule: ConsecutiveHoursRuleSchema.optional(),
  minimumWage: MinimumWageRuleSchema.extend({
    ratesKnownThrough: z.string().optional().describe('Last date the schedule was confirmed for.'),
    source: z.string().optional(),
  }).optional(),
  flatSumBonusOvertime: FlatSumBonusOvertimeSchema.optional(),
  shiftPremiums: ShiftPremiumRulesSchema.optional(),
  tipCredit: TipCreditRuleSchema.optional(),
  exemptSalary: ExemptSalaryRuleSchema.extend({
    ratesKnownThrough: z.string().optional().describe('Last date the schedule was confirmed for.'),
    source: z.string().optional(),
  }).optional(),
  localMinimumWages: z.array(LocalMinimumWageSchema),
});

export const RulesResponseSchema = z.object({
  engineVersion: z.string(),
  rules: z.array(RuleCatalogEntrySchema),
});

export const ProblemDetailsSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  detail: z.string(),
  instance: z.string(),
  correlationId: z.string(),
  errors: z.array(FieldErrorSchema).optional(),
});
