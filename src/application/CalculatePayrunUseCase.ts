import { DateTime } from 'luxon';
import {
  createPolicyRuleSet,
  DomainValidationError,
  JURISDICTION_PRESETS,
  LOCAL_MINIMUM_WAGES,
  Money,
  PayrollEngine,
  resolveLocalWageRules,
  Salary,
  salaryWorkweekKeys,
  Timecard,
  WorkdaySegmenter,
  WorkInterval,
  type AdditionalEarning,
  type AdditionalEarningType,
  type AuditEntry,
  type BonusAllocationMethod,
  type BonusType,
  type NondiscretionaryBonus,
  type WorkweekHours,
  type CategoryDelta,
  type CategoryTotal,
  type HolidayPolicyConfig,
  type JurisdictionPolicy,
  type LocalMinimumWage,
  type MoneyJSON,
  type PayLedger,
  type PayStatement,
  type PolicyDecisionDiffEntry,
  type PolicyRuleSet,
  type RoundingMode,
  type SalaryTerms,
  type StateLocalOverrideHooks,
  type WorkdayFacts,
  type WorkIntervalKind,
  type WorkweekConfig,
} from '../domain/index.js';

export const ENGINE_VERSION = '1.0.0';

export const RULE_VERSIONS: Readonly<Record<string, string>> = {
  'US-FLSA': '2026.8',
  'US-CA': '2026.9',
  'US-NV': '2026.8',
  'US-AK': '2026.8',
  'US-CO': '2026.9',
  PR: '2026.8',
};

export interface PayPeriodInput {
  readonly startDate: string;
  readonly endDate: string;
}

export interface RateInput {
  readonly code?: string;
  readonly rateMinor: number;
  readonly isPrimary?: boolean;
}

/** Pay by salary instead of by the hour; see SalaryTerms. */
export type SalaryInput = SalaryTerms;

export interface PayrunTimeEntryInput {
  readonly id: string;
  readonly startUtc: string;
  readonly endUtc: string;
  readonly timezone?: string;
  readonly kind: WorkIntervalKind;
  readonly rateCode?: string;
  readonly rateMinor?: number;
  /** Hours paid by piece rate or commission instead of by the hour. */
  readonly paidByOutput?: boolean;
  /** Tip credit per hour taken toward minimum wage. */
  readonly tipCreditMinor?: number;
  /** City or county worked in, instead of the pay run's localityCode; null for none. */
  readonly localityCode?: string | null;
}

/** Pay other than hourly wages and bonuses; see AdditionalEarning for the three shapes. */
export interface AdditionalEarningInput {
  readonly id: string;
  readonly type: AdditionalEarningType;
  readonly amountMinor?: number;
  readonly earnedOn?: string;
  readonly paidOn?: string;
  readonly earnedWorkweekKeys?: readonly string[];
  readonly allocation?: BonusAllocationMethod;
  readonly hourlyMinor?: number;
  readonly entryIds?: readonly string[];
  readonly description?: string;
}

export interface BonusInput {
  readonly id: string;
  /** Required unless bonusType is PERCENT_OF_TOTAL_EARNINGS. */
  readonly amountMinor?: number;
  readonly bonusType: BonusType;
  /** PERCENT_OF_TOTAL_EARNINGS only: the percentage, e.g. "10". */
  readonly percentOfEarnings?: string;
  readonly paidOn: string;
  readonly earnedWorkweekKeys: readonly string[];
  readonly allocation?: BonusAllocationMethod;
  readonly description?: string;
}

/** What time entries cannot show about one workday; see WorkdayFacts. */
export type WorkdayInput = Omit<WorkdayFacts, 'isCarryIn'>;

export interface CalculatePayrunInput {
  readonly timecardId?: string;
  readonly employeeId: string;
  readonly payPeriod: PayPeriodInput;
  readonly timezone: string;
  readonly currency?: string;
  readonly roundingMode?: RoundingMode;
  readonly baseRateMinor?: number;
  readonly baseRateDecimal?: string;
  readonly rates?: readonly RateInput[];
  /** Instead of baseRateMinor, baseRateDecimal or rates. Time entries are then optional. */
  readonly salary?: SalaryInput;
  readonly jurisdictionCode: string;
  /**
   * City or county the work was done in, e.g. "US-CA-SAN-FRANCISCO". Its minimum wage applies
   * where higher. Entries may name their own.
   */
  readonly localityCode?: string;
  /** Total number of employees, needed where a local minimum wage depends on employer size. */
  readonly employerSize?: number;
  readonly policyOverrides?: StateLocalOverrideHooks;
  readonly workweek?: Partial<WorkweekConfig>;
  readonly holiday?: Partial<HolidayPolicyConfig>;
  readonly entries: readonly PayrunTimeEntryInput[];
  /**
   * Entries from the previous pay period that fall in a workweek shared with this one
   * (starting within 7 days before payPeriod.startDate). They count toward weekly/daily
   * thresholds, consecutive-day streaks and the regular rate, but are not paid again.
   */
  readonly priorPeriodEntries?: readonly PayrunTimeEntryInput[];
  /** Longest single entry accepted, in minutes (default 1440 = 24h). */
  readonly maxIntervalMinutes?: number;
  /** Nondiscretionary bonuses paid in this pay run. */
  readonly bonuses?: readonly BonusInput[];
  /**
   * Hours of earlier workweeks a bonus was earned in (the workweekHours of the pay runs that
   * covered them), so the bonus overtime in those weeks can be trued up.
   */
  readonly priorWorkweeks?: readonly WorkweekHours[];
  /**
   * Break, schedule and reporting facts per workday, for California premiums. Dates in the 7
   * days before payPeriod.startDate describe priorPeriodEntries and are not paid again.
   */
  readonly workdays?: readonly WorkdayInput[];
  /**
   * Shift differentials, commissions, piece rates, service charges and tips. An earnedOn date in
   * the 7 days before payPeriod.startDate means it was paid in the prior period and is given
   * only for a workweek shared with this one.
   */
  readonly additionalEarnings?: readonly AdditionalEarningInput[];
}

export interface SerializablePayLine {
  readonly id: string;
  readonly category: string;
  readonly workweekKey: string;
  readonly localDate: string;
  readonly minutes: number;
  readonly baseRate: MoneyJSON;
  readonly multiplier: string;
  readonly amount: MoneyJSON;
  readonly ruleId: string;
}

export interface SerializableWorkweekHours {
  readonly workweekKey: string;
  readonly workedMinutes: number;
  readonly overtime: { multiplier: string; minutes: number; creditableMinutes?: number }[];
  readonly totalEarningsMinor?: number;
  readonly unusedHolidayCreditMinor?: number;
  readonly premiumPayMinutes?: number;
  readonly premiumPayMinor?: number;
}

export interface PayrunCalculationOutput {
  readonly statementId: string;
  readonly timecardId: string;
  readonly employeeId: string;
  readonly jurisdictionId: string;
  readonly payPeriod: PayPeriodInput;
  readonly currency: string;
  readonly grossPay: MoneyJSON;
  readonly totalWorkedMinutes: number;
  readonly totalUnworkedHolidayMinutes: number;
  readonly totalPtoMinutes: number;
  readonly totalsByCategory: Readonly<Record<string, CategoryTotal>>;
  readonly ledger: PayLedger;
  readonly lines: readonly SerializablePayLine[];
  readonly workweekHours: readonly SerializableWorkweekHours[];
  readonly revisedPriorWorkweeks: readonly SerializableWorkweekHours[];
  /** Prior workweeks filled in from pay run history. Absent without a history. */
  readonly loadedPriorWorkweeks?: readonly SerializableWorkweekHours[];
  readonly auditTrail: readonly AuditEntry[];
}

export interface BatchItemError {
  readonly code: string;
  readonly message: string;
}

export interface BatchItemResult {
  readonly index: number;
  readonly employeeId: string;
  readonly status: 'ok' | 'error';
  readonly result?: PayrunCalculationOutput;
  readonly error?: BatchItemError;
}

export interface BatchAggregateSummary {
  readonly totalCount: number;
  readonly succeededCount: number;
  readonly failedCount: number;
  readonly totalGrossPayMinor: number;
  readonly totalWorkedMinutes: number;
  readonly totalUnworkedHolidayMinutes: number;
  readonly totalPtoMinutes: number;
  readonly totalsByCategory: Readonly<Record<string, CategoryTotal>>;
}

export interface BatchPayrunOutput {
  readonly results: readonly BatchItemResult[];
  readonly summary: BatchAggregateSummary;
}

export interface BucketDeltaOutput extends CategoryDelta {
  readonly deltaHours: number;
}

export interface PayrunDiffOutput {
  readonly beforeStatementId: string;
  readonly afterStatementId: string;
  readonly timecardId: string;
  readonly employeeId: string;
  readonly currency: string;
  readonly hasChanges: boolean;
  readonly grossPayDeltaMinor: number;
  readonly workedMinutesDelta: number;
  readonly workedHoursDelta: number;
  readonly bucketDeltas: readonly BucketDeltaOutput[];
  readonly policyDecisionDiff: readonly PolicyDecisionDiffEntry[];
  readonly beforeGrossPay: MoneyJSON;
  readonly afterGrossPay: MoneyJSON;
}

export interface RuleCatalogEntry {
  readonly id: string;
  readonly version: string;
  readonly name: string;
  readonly dailyWindowMode: JurisdictionPolicy['dailyWindowMode'];
  readonly dailyOvertimeTiers: JurisdictionPolicy['dailyOvertimeTiers'];
  readonly dailyWageThreshold?: JurisdictionPolicy['dailyWageThreshold'];
  readonly weeklyOvertimeThresholdMinutes: number;
  readonly weeklyOvertimeMultiplier: string;
  readonly weeklyOvertimeRuleId: string;
  readonly consecutiveDayRule?: JurisdictionPolicy['consecutiveDayRule'];
  readonly consecutiveHoursRule?: JurisdictionPolicy['consecutiveHoursRule'];
  readonly minimumWage?: JurisdictionPolicy['minimumWage'];
  readonly flatSumBonusOvertime?: JurisdictionPolicy['flatSumBonusOvertime'];
  readonly shiftPremiums?: JurisdictionPolicy['shiftPremiums'];
  readonly tipCredit?: JurisdictionPolicy['tipCredit'];
  readonly exemptSalary?: JurisdictionPolicy['exemptSalary'];
  readonly localMinimumWages: readonly LocalMinimumWage[];
}

export function timecardIdOf(input: CalculatePayrunInput): string {
  return input.timecardId ?? `tc-${input.employeeId}-${input.payPeriod.startDate}`;
}

export function serializeWorkweekHours(w: WorkweekHours): SerializableWorkweekHours {
  return {
    workweekKey: w.workweekKey,
    workedMinutes: w.workedMinutes,
    overtime: w.overtime.map((o) => ({
      multiplier: o.multiplier,
      minutes: o.minutes,
      ...(o.creditableMinutes !== undefined ? { creditableMinutes: o.creditableMinutes } : {}),
    })),
    ...(w.totalEarningsMinor !== undefined ? { totalEarningsMinor: w.totalEarningsMinor } : {}),
    ...(w.unusedHolidayCreditMinor !== undefined
      ? { unusedHolidayCreditMinor: w.unusedHolidayCreditMinor }
      : {}),
    ...(w.premiumPayMinutes !== undefined ? { premiumPayMinutes: w.premiumPayMinutes } : {}),
    ...(w.premiumPayMinor !== undefined ? { premiumPayMinor: w.premiumPayMinor } : {}),
  };
}

function serializeStatement(
  stmt: PayStatement,
  payPeriod: PayPeriodInput,
): PayrunCalculationOutput {
  return {
    statementId: stmt.statementId,
    timecardId: stmt.timecardId,
    employeeId: stmt.employeeId,
    jurisdictionId: stmt.jurisdictionId,
    payPeriod,
    currency: stmt.currency,
    grossPay: stmt.grossPay.toJSON(),
    totalWorkedMinutes: stmt.totalWorkedMinutes,
    totalUnworkedHolidayMinutes: stmt.totalUnworkedHolidayMinutes,
    totalPtoMinutes: stmt.totalPtoMinutes,
    totalsByCategory: stmt.totalsByCategory,
    ledger: stmt.ledger,
    lines: stmt.lines.map((l) => ({
      id: l.id,
      category: l.category,
      workweekKey: l.workweekKey,
      localDate: l.localDate,
      minutes: l.minutes,
      baseRate: l.baseRate.toJSON(),
      multiplier: l.multiplier,
      amount: l.amount.toJSON(),
      ruleId: l.ruleId,
    })),
    workweekHours: stmt.workweekHours.map(serializeWorkweekHours),
    revisedPriorWorkweeks: stmt.revisedPriorWorkweeks.map(serializeWorkweekHours),
    auditTrail: stmt.auditTrail,
  };
}

export class CalculatePayrunUseCase {
  constructor(private readonly engine: PayrollEngine = new PayrollEngine()) {}

  listRules(): readonly RuleCatalogEntry[] {
    return Object.values(JURISDICTION_PRESETS).map((preset) => ({
      id: preset.id,
      version: RULE_VERSIONS[preset.id] ?? '2026.8',
      name: preset.name,
      dailyWindowMode: preset.dailyWindowMode,
      dailyOvertimeTiers: preset.dailyOvertimeTiers,
      dailyWageThreshold: preset.dailyWageThreshold,
      weeklyOvertimeThresholdMinutes: preset.weeklyOvertimeThresholdMinutes,
      weeklyOvertimeMultiplier: preset.weeklyOvertimeMultiplier,
      weeklyOvertimeRuleId: preset.weeklyOvertimeRuleId,
      consecutiveDayRule: preset.consecutiveDayRule,
      consecutiveHoursRule: preset.consecutiveHoursRule,
      minimumWage: preset.minimumWage,
      flatSumBonusOvertime: preset.flatSumBonusOvertime,
      shiftPremiums: preset.shiftPremiums,
      tipCredit: preset.tipCredit,
      exemptSalary: preset.exemptSalary,
      localMinimumWages: Object.values(LOCAL_MINIMUM_WAGES).filter((l) => l.jurisdictionId === preset.id),
    }));
  }

  /** Checks the input and builds what the engine calculates from. */
  private prepare(input: CalculatePayrunInput): { timecard: Timecard; policy: PolicyRuleSet } {
    if (input.payPeriod.endDate < input.payPeriod.startDate) {
      throw new DomainValidationError(
        `payPeriod.endDate (${input.payPeriod.endDate}) must be on or after payPeriod.startDate (${input.payPeriod.startDate})`,
      );
    }

    const baseJurisdiction = JURISDICTION_PRESETS[input.jurisdictionCode];
    if (!baseJurisdiction) {
      throw new DomainValidationError(
        `Unsupported jurisdictionCode: "${input.jurisdictionCode}". Supported codes: ${Object.keys(JURISDICTION_PRESETS).join(', ')}`,
      );
    }

    const currency = (input.currency ?? 'USD').toUpperCase();
    const roundingMode = input.roundingMode ?? 'HALF_EVEN';
    const salary = this.resolveSalary(input, currency, roundingMode);
    const hourlyRate = salary?.hourlyRate ?? this.resolveHourlyRate(input, currency, roundingMode);

    const localityCodes = new Set(
      [input, ...input.entries, ...(input.priorPeriodEntries ?? [])]
        .map((source) => source.localityCode)
        .filter((code) => code !== undefined && code !== null),
    );

    const policy = createPolicyRuleSet({
      jurisdiction: baseJurisdiction,
      workweek: {
        timezone: input.timezone,
        ...input.workweek,
      },
      holiday: input.holiday,
      roundingMode,
      currency,
      overrides: input.policyOverrides,
      localWages:
        localityCodes.size > 0
          ? {
              defaultCode: input.localityCode,
              byCode: new Map(
                [...localityCodes].map((code) => [
                  code,
                  resolveLocalWageRules(code, baseJurisdiction.id, input.employerSize),
                ]),
              ),
            }
          : undefined,
    });

    const rateByCode = new Map<string, number>();
    if (input.rates) {
      for (const r of input.rates) {
        if (r.code) {
          rateByCode.set(r.code, r.rateMinor);
        }
      }
    }

    const startDate = input.payPeriod.startDate;
    const endDate = input.payPeriod.endDate;
    const carryInEarliest = DateTime.fromISO(startDate).minus({ days: 7 }).toISODate()!;
    const localStartDate = (entry: PayrunTimeEntryInput): string => {
      const zone = entry.timezone ?? input.timezone;
      const dt = DateTime.fromISO(entry.startUtc, { setZone: true }).setZone(zone);
      if (!dt.isValid) {
        throw new DomainValidationError(
          `Entry "${entry.id}" has an invalid startUtc or timezone (${entry.startUtc}, ${zone})`,
        );
      }
      return dt.toISODate()!;
    };

    for (const entry of input.entries) {
      const d = localStartDate(entry);
      if (d < startDate || d > endDate) {
        throw new DomainValidationError(
          `Entry "${entry.id}" starts on ${d}, outside payPeriod ${startDate}..${endDate}. ` +
            'Hours from an earlier part of a shared workweek belong in priorPeriodEntries.',
        );
      }
    }
    for (const entry of input.priorPeriodEntries ?? []) {
      const d = localStartDate(entry);
      if (d >= startDate || d < carryInEarliest) {
        throw new DomainValidationError(
          `priorPeriodEntries "${entry.id}" starts on ${d}; carry-in entries must start between ${carryInEarliest} and the day before ${startDate}.`,
        );
      }
    }

    const toInterval = (entry: PayrunTimeEntryInput): WorkInterval => {
      if (entry.paidByOutput && (entry.rateMinor !== undefined || entry.rateCode !== undefined)) {
        throw new DomainValidationError(
          `Entry "${entry.id}" is paidByOutput, so it must not also have a rate`,
        );
      }
      let hourlyRateMinor: number | undefined;
      if (entry.rateMinor !== undefined) {
        hourlyRateMinor = entry.rateMinor;
      } else if (entry.rateCode !== undefined) {
        const lookedUp = rateByCode.get(entry.rateCode);
        if (lookedUp === undefined) {
          throw new DomainValidationError(
            `Unknown rateCode "${entry.rateCode}" on entry "${entry.id}"`,
          );
        }
        hourlyRateMinor = lookedUp;
      }

      return WorkInterval.create({
        id: entry.id,
        startUtc: entry.startUtc,
        endUtc: entry.endUtc,
        timezone: entry.timezone ?? input.timezone,
        kind: entry.kind,
        hourlyRateMinor,
        paidByOutput: entry.paidByOutput,
        tipCreditMinor: entry.tipCreditMinor,
        localityCode: entry.localityCode,
      });
    };

    const intervals = input.entries.map(toInterval);
    const carryInIntervals = (input.priorPeriodEntries ?? []).map(toInterval);

    const bonuses: NondiscretionaryBonus[] = (input.bonuses ?? []).map((b) => {
      if (b.paidOn < startDate || b.paidOn > endDate) {
        throw new DomainValidationError(
          `Bonus "${b.id}" paidOn ${b.paidOn} is outside payPeriod ${startDate}..${endDate}`,
        );
      }
      return {
        id: b.id,
        amount: b.amountMinor !== undefined ? Money.fromMinorUnits(b.amountMinor, currency) : undefined,
        bonusType: b.bonusType,
        percentOfEarnings: b.percentOfEarnings,
        paidOn: b.paidOn,
        earnedWorkweekKeys: b.earnedWorkweekKeys,
        allocation: b.allocation,
        description: b.description,
      };
    });

    const workdays: WorkdayFacts[] = (input.workdays ?? []).map((day) => {
      if (day.date > endDate || day.date < carryInEarliest) {
        throw new DomainValidationError(
          `workdays date ${day.date} is outside payPeriod ${startDate}..${endDate} and the 7 days before it`,
        );
      }
      return { ...day, isCarryIn: day.date < startDate };
    });

    const additionalEarnings: AdditionalEarning[] = (input.additionalEarnings ?? []).map((e) => {
      const { amountMinor, hourlyMinor, ...rest } = e;
      if (e.paidOn !== undefined && (e.paidOn < startDate || e.paidOn > endDate)) {
        throw new DomainValidationError(
          `Additional earning "${e.id}" paidOn ${e.paidOn} is outside payPeriod ${startDate}..${endDate}`,
        );
      }
      if (e.earnedOn !== undefined && (e.earnedOn < carryInEarliest || e.earnedOn > endDate)) {
        throw new DomainValidationError(
          `Additional earning "${e.id}" earnedOn ${e.earnedOn} is outside payPeriod ${startDate}..${endDate} and the 7 days before it. ` +
            'For pay earned in earlier workweeks, give paidOn and earnedWorkweekKeys.',
        );
      }
      return {
        ...rest,
        ...(amountMinor !== undefined ? { amount: Money.fromMinorUnits(amountMinor, currency) } : {}),
        ...(hourlyMinor !== undefined ? { hourly: Money.fromMinorUnits(hourlyMinor, currency) } : {}),
        isCarryIn: e.earnedOn !== undefined && e.earnedOn < startDate,
      };
    });

    const timecardId = timecardIdOf(input);

    const timecard = Timecard.create({
      id: timecardId,
      employeeId: input.employeeId,
      hourlyRate,
      intervals: [...intervals, ...carryInIntervals],
      carryInIntervalIds: carryInIntervals.map((i) => i.id),
      maxIntervalMinutes: input.maxIntervalMinutes,
      bonuses,
      priorWorkweeks: input.priorWorkweeks,
      workdays,
      additionalEarnings,
      salary,
    });

    return { timecard, policy };
  }

  private computeStatement(input: CalculatePayrunInput): PayStatement {
    const { timecard, policy } = this.prepare(input);
    return this.engine.calculate(timecard, policy);
  }

  /**
   * Earlier workweeks the pay run's bonuses and additional earnings were earned in, that it has
   * no hours in and does not give in priorWorkweeks.
   */
  missingPriorWorkweeks(input: CalculatePayrunInput): string[] {
    const earned = new Set(
      [...(input.bonuses ?? []), ...(input.additionalEarnings ?? [])].flatMap(
        (pay) => pay.earnedWorkweekKeys ?? [],
      ),
    );
    if (earned.size === 0) return [];

    const { timecard, policy } = this.prepare(input);
    for (const week of timecard.priorWorkweeks) earned.delete(week.workweekKey);
    if (timecard.salary) {
      for (const key of salaryWorkweekKeys(timecard.salary, policy.workweek)) earned.delete(key);
    }
    for (const item of new WorkdaySegmenter().segment(timecard.intervals, policy)) {
      if (item.kind === 'WORKED') earned.delete(item.workweekKey);
    }
    return [...earned].sort();
  }

  private resolveSalary(
    input: CalculatePayrunInput,
    currency: string,
    roundingMode: RoundingMode,
  ): Salary | undefined {
    if (!input.salary) return undefined;
    if (
      input.baseRateMinor !== undefined ||
      input.baseRateDecimal !== undefined ||
      (input.rates?.length ?? 0) > 0
    ) {
      throw new DomainValidationError(
        'Give either a salary or an hourly rate (baseRateMinor, baseRateDecimal or rates), not both',
      );
    }
    return Salary.create({
      ...input.salary,
      periodStart: input.payPeriod.startDate,
      periodEnd: input.payPeriod.endDate,
      currency,
      roundingMode,
    });
  }

  private resolveHourlyRate(
    input: CalculatePayrunInput,
    currency: string,
    roundingMode: RoundingMode,
  ): Money {
    if (input.baseRateMinor !== undefined) {
      return Money.fromMinorUnits(input.baseRateMinor, currency);
    }
    if (input.baseRateDecimal !== undefined) {
      return Money.fromDecimal(input.baseRateDecimal, currency, roundingMode);
    }
    if (input.rates && input.rates.length > 0) {
      const primary = input.rates.find((r) => r.isPrimary) ?? input.rates[0]!;
      return Money.fromMinorUnits(primary.rateMinor, currency);
    }
    throw new DomainValidationError(
      'One of baseRateMinor, baseRateDecimal, a non-empty rates array, or salary must be provided',
    );
  }

  execute(input: CalculatePayrunInput): PayrunCalculationOutput {
    const statement = this.computeStatement(input);
    return serializeStatement(statement, input.payPeriod);
  }

  executeBatch(items: readonly CalculatePayrunInput[]): BatchPayrunOutput {
    const results: BatchItemResult[] = [];
    let succeededCount = 0;
    let failedCount = 0;
    let totalGrossPayMinor = 0;
    let totalWorkedMinutes = 0;
    let totalUnworkedHolidayMinutes = 0;
    let totalPtoMinutes = 0;
    const aggregateCategories: Record<string, { minutes: number; amountMinor: number }> = {};

    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      try {
        const output = this.execute(item);
        succeededCount += 1;
        totalGrossPayMinor += output.grossPay.minorUnits;
        totalWorkedMinutes += output.totalWorkedMinutes;
        totalUnworkedHolidayMinutes += output.totalUnworkedHolidayMinutes;
        totalPtoMinutes += output.totalPtoMinutes;

        for (const [cat, total] of Object.entries(output.totalsByCategory)) {
          const existing = aggregateCategories[cat];
          if (existing) {
            existing.minutes += total.minutes;
            existing.amountMinor += total.amountMinor;
          } else {
            aggregateCategories[cat] = {
              minutes: total.minutes,
              amountMinor: total.amountMinor,
            };
          }
        }

        results.push({
          index: i,
          employeeId: item.employeeId,
          status: 'ok',
          result: output,
        });
      } catch (err) {
        failedCount += 1;
        const message = err instanceof Error ? err.message : String(err);
        const code =
          err instanceof DomainValidationError
            ? 'DOMAIN_VALIDATION_ERROR'
            : 'CALCULATION_ERROR';
        results.push({
          index: i,
          employeeId: item.employeeId,
          status: 'error',
          error: { code, message },
        });
      }
    }

    const sortedTotals: Record<string, CategoryTotal> = {};
    for (const key of Object.keys(aggregateCategories).sort()) {
      sortedTotals[key] = aggregateCategories[key]!;
    }

    return {
      results,
      summary: {
        totalCount: items.length,
        succeededCount,
        failedCount,
        totalGrossPayMinor,
        totalWorkedMinutes,
        totalUnworkedHolidayMinutes,
        totalPtoMinutes,
        totalsByCategory: sortedTotals,
      },
    };
  }

  executeDiff(
    previousPayload: CalculatePayrunInput,
    updatedPayload: CalculatePayrunInput,
  ): PayrunDiffOutput {
    const beforeStmt = this.computeStatement(previousPayload);
    const afterStmt = this.computeStatement(updatedPayload);
    const diff = this.engine.diff(beforeStmt, afterStmt);

    return {
      beforeStatementId: diff.beforeStatementId,
      afterStatementId: diff.afterStatementId,
      timecardId: diff.timecardId,
      employeeId: diff.employeeId,
      currency: diff.currency,
      hasChanges: diff.hasChanges,
      grossPayDeltaMinor: diff.grossPayDeltaMinor,
      workedMinutesDelta: diff.workedMinutesDelta,
      workedHoursDelta: Number((diff.workedMinutesDelta / 60).toFixed(4)),
      bucketDeltas: diff.categoryDeltas.map((d) => ({
        ...d,
        deltaHours: Number((d.deltaMinutes / 60).toFixed(4)),
      })),
      policyDecisionDiff: diff.policyDecisionDiff,
      beforeGrossPay: beforeStmt.grossPay.toJSON(),
      afterGrossPay: afterStmt.grossPay.toJSON(),
    };
  }
}
