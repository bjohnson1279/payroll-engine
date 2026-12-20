import { Decimal } from 'decimal.js';
import { DateTime } from 'luxon';
import type { PayCategory } from '../types.js';
import type { Timecard } from '../entities/Timecard.js';
import type { AuditEntry } from '../value-objects/AuditEntry.js';
import type {
  ConsecutiveHoursRule,
  OvertimeTier,
  PolicyConfig,
} from '../value-objects/PolicyConfig.js';
import { WorkdaySegmenter, type SegmentedWorkItem } from './WorkdaySegmenter.js';

export interface ClassifiedSlice {
  readonly sourceIntervalId: string;
  readonly workweekKey: string;
  readonly localDate: string;
  readonly startUtcMillis: number;
  readonly endUtcMillis: number;
  readonly minutes: number;
  readonly category: PayCategory;
  readonly multiplier: string;
  readonly ruleId: string;
  readonly isHolidayDate: boolean;
  readonly hourlyRateMinor?: number;
  /**
   * Set on HOLIDAY_WORKED slices that are also overtime hours under STACK mode: the
   * overtime multiplier whose premium is stacked on top of the holiday premium
   * (`multiplier` = holiday + overtime - 1).
   */
  readonly stackedOvertimeMultiplier?: string;
  /**
   * Set on HOLIDAY_WORKED slices that are also overtime hours under OFFSET_WEEKLY_OT mode:
   * the overtime multiplier already satisfied by the (creditable, >= 1.5x) holiday premium.
   */
  readonly absorbedOvertimeMultiplier?: string;
}

export interface ClassificationResult {
  readonly slices: readonly ClassifiedSlice[];
  readonly auditEntries: readonly Omit<AuditEntry, 'sequence'>[];
}

export class OvertimeClassifier {
  constructor(private readonly segmenter: WorkdaySegmenter = new WorkdaySegmenter()) {}

  classify(timecard: Timecard, policy: PolicyConfig): ClassificationResult {
    const auditEntries: Omit<AuditEntry, 'sequence'>[] = [];
    const segments = this.segmenter.segment(timecard.intervals, policy);
    const { jurisdiction, holiday } = policy;

    // 1. Evaluate employer coverage overrides
    let dailyOvertimeSuppressed = false;
    let weeklyThresholdMinutes = jurisdiction.weeklyOvertimeThresholdMinutes;

    if (jurisdiction.employerCoverage) {
      const cov = jurisdiction.employerCoverage;
      if (cov.nonCoveredExemptFromDailyOvertime) {
        dailyOvertimeSuppressed = true;
        auditEntries.push({
          ruleId: cov.ruleId,
          category: 'POLICY_DECISION',
          explanation:
            cov.description ??
            `Employer/employee marked non-covered; daily overtime tiers suppressed under ${cov.ruleId}.`,
          metadata: { nonCoveredExemptFromDailyOvertime: true },
        });
      } else if (
        cov.minEmployeesForDailyOvertime !== undefined &&
        cov.employeeCount !== undefined
      ) {
        const exempt = cov.employeeCount < cov.minEmployeesForDailyOvertime;
        if (exempt) {
          dailyOvertimeSuppressed = true;
        }
        auditEntries.push({
          ruleId: cov.ruleId,
          category: 'POLICY_DECISION',
          explanation: exempt
            ? `Small-employer exemption applied (${cov.employeeCount} < ${cov.minEmployeesForDailyOvertime} employees); daily overtime suppressed.`
            : `Employer meets headcount threshold (${cov.employeeCount} >= ${cov.minEmployeesForDailyOvertime} employees); daily overtime active.`,
          metadata: {
            employeeCount: cov.employeeCount,
            minEmployeesForDailyOvertime: cov.minEmployeesForDailyOvertime,
            dailyOvertimeSuppressed: exempt,
          },
        });
      }

      if (cov.weeklyOvertimeThresholdOverrideMinutes !== undefined) {
        weeklyThresholdMinutes = cov.weeklyOvertimeThresholdOverrideMinutes;
        auditEntries.push({
          ruleId: cov.ruleId,
          category: 'POLICY_DECISION',
          explanation: `Weekly overtime threshold overridden to ${weeklyThresholdMinutes / 60}h (${weeklyThresholdMinutes}m).`,
          metadata: { weeklyOvertimeThresholdMinutes: weeklyThresholdMinutes },
        });
      }
    }

    // 2. Evaluate wage-threshold eligibility gate (e.g., US-NV 1.5x min wage)
    if (!dailyOvertimeSuppressed && jurisdiction.dailyWageThreshold) {
      const gate = jurisdiction.dailyWageThreshold;
      const thresholdMinor = new Decimal(gate.minWageHourlyMinor).mul(gate.thresholdMultiplier);
      const rateMinor = new Decimal(timecard.hourlyRate.minorUnits);
      const qualifiesForDailyOt = rateMinor.lt(thresholdMinor);

      if (!qualifiesForDailyOt) {
        dailyOvertimeSuppressed = true;
      }

      auditEntries.push({
        ruleId: gate.ruleId,
        category: 'POLICY_DECISION',
        rateMinor: timecard.hourlyRate.minorUnits,
        explanation: qualifiesForDailyOt
          ? `Hourly rate ($${timecard.hourlyRate.toDecimalString()}/hr) is below ${gate.thresholdMultiplier}x minimum wage threshold ($${thresholdMinor.div(100).toFixed(2)}/hr); daily overtime applies.`
          : `Hourly rate ($${timecard.hourlyRate.toDecimalString()}/hr) meets or exceeds ${gate.thresholdMultiplier}x minimum wage threshold ($${thresholdMinor.div(100).toFixed(2)}/hr); daily overtime suppressed.`,
        metadata: {
          hourlyRateMinor: timecard.hourlyRate.minorUnits,
          thresholdMinor: thresholdMinor.toNumber(),
          dailyOvertimeEligible: qualifiesForDailyOt,
        },
      });
    }

    // 3. Resolve effective daily overtime tiers (accounting for alternative workweek e.g. 4/10)
    let effectiveDailyTiers: readonly OvertimeTier[] = dailyOvertimeSuppressed
      ? []
      : [...jurisdiction.dailyOvertimeTiers].sort((a, b) => a.afterMinutes - b.afterMinutes);

    if (!dailyOvertimeSuppressed && jurisdiction.alternativeWorkweek?.enabled) {
      const alt = jurisdiction.alternativeWorkweek;
      const adjustedTiers: OvertimeTier[] = [
        {
          afterMinutes: alt.dailyStraightTimeLimitMinutes,
          multiplier: '1.5',
          category: 'OVERTIME_DAILY',
          ruleId: `${alt.ruleId}_DAILY_OT`,
        },
      ];
      if (alt.dailyDoubleTimeThresholdMinutes !== undefined) {
        adjustedTiers.push({
          afterMinutes: alt.dailyDoubleTimeThresholdMinutes,
          multiplier: '2.0',
          category: 'DOUBLE_TIME_DAILY',
          ruleId: `${alt.ruleId}_DAILY_DT`,
        });
      }
      effectiveDailyTiers = adjustedTiers.sort((a, b) => a.afterMinutes - b.afterMinutes);

      auditEntries.push({
        ruleId: alt.ruleId,
        category: 'POLICY_DECISION',
        explanation:
          alt.description ??
          `Alternative workweek enabled: daily straight-time limit set to ${alt.dailyStraightTimeLimitMinutes / 60}h.`,
        metadata: {
          dailyStraightTimeLimitMinutes: alt.dailyStraightTimeLimitMinutes,
          dailyDoubleTimeThresholdMinutes: alt.dailyDoubleTimeThresholdMinutes,
          scheduledWorkdaysPerWeek: alt.scheduledWorkdaysPerWeek,
        },
      });
    }

    // 4. Determine 7th consecutive workday dates and unscheduled alternative-workweek dates per workweek
    const consecutiveDayTargets = this.resolveConsecutiveDayTargets(
      segments,
      policy,
      auditEntries,
    );
    const unscheduledAltDayTargets = dailyOvertimeSuppressed
      ? new Set<string>()
      : this.resolveUnscheduledAltWorkweekDates(segments, policy, auditEntries);

    // 5. Classify daily / 7th-day / unscheduled-alt-day / non-worked segments
    const dailyClassified: ClassifiedSlice[] = [];
    const windowAccumulatedMinutes = new Map<string, number>();
    const seventhDayAccumulatedMinutes = new Map<string, number>();
    const unscheduledAltAccumulatedMinutes = new Map<string, number>();

    for (const seg of segments) {
      if (seg.kind === 'UNWORKED_HOLIDAY') {
        dailyClassified.push({
          sourceIntervalId: seg.sourceIntervalId,
          workweekKey: seg.workweekKey,
          localDate: seg.localDate,
          startUtcMillis: seg.startUtcMillis,
          endUtcMillis: seg.endUtcMillis,
          minutes: seg.minutes,
          category: 'HOLIDAY_UNWORKED',
          multiplier: '1.0',
          ruleId: 'HOLIDAY_UNWORKED_PAY',
          isHolidayDate: true,
          hourlyRateMinor: seg.hourlyRateMinor,
        });
        continue;
      }

      if (seg.kind === 'PTO') {
        dailyClassified.push({
          sourceIntervalId: seg.sourceIntervalId,
          workweekKey: seg.workweekKey,
          localDate: seg.localDate,
          startUtcMillis: seg.startUtcMillis,
          endUtcMillis: seg.endUtcMillis,
          minutes: seg.minutes,
          category: 'PTO',
          multiplier: '1.0',
          ruleId: 'PTO_UNWORKED_PAY',
          isHolidayDate: seg.isHolidayDate,
          hourlyRateMinor: seg.hourlyRateMinor,
        });
        continue;
      }

      const dayKey = `${seg.workweekKey}::${seg.localDate}`;
      if (consecutiveDayTargets.has(dayKey) && jurisdiction.consecutiveDayRule) {
        const prevMins = seventhDayAccumulatedMinutes.get(dayKey) ?? 0;
        const tiers = [...jurisdiction.consecutiveDayRule.tiers].sort(
          (a, b) => a.afterMinutes - b.afterMinutes,
        );
        const slices = this.applyTiersToSegment(seg, prevMins, tiers);
        dailyClassified.push(...slices);
        seventhDayAccumulatedMinutes.set(dayKey, prevMins + seg.minutes);
        continue;
      }

      if (
        unscheduledAltDayTargets.has(dayKey) &&
        jurisdiction.alternativeWorkweek?.unscheduledDayTiers?.length
      ) {
        const prevMins = unscheduledAltAccumulatedMinutes.get(dayKey) ?? 0;
        const tiers = [...jurisdiction.alternativeWorkweek.unscheduledDayTiers].sort(
          (a, b) => a.afterMinutes - b.afterMinutes,
        );
        const slices = this.applyTiersToSegment(seg, prevMins, tiers);
        dailyClassified.push(...slices);
        unscheduledAltAccumulatedMinutes.set(dayKey, prevMins + seg.minutes);
        continue;
      }

      // Standard workday (or rolling 24h window) daily tier classification
      const prevWindowMins = windowAccumulatedMinutes.get(seg.workdayWindowKey) ?? 0;
      const slices = this.applyTiersToSegment(seg, prevWindowMins, effectiveDailyTiers);
      dailyClassified.push(...slices);
      windowAccumulatedMinutes.set(seg.workdayWindowKey, prevWindowMins + seg.minutes);
    }

    // 5b. Consecutive-hours overtime across workday boundaries (e.g., CO COMPS > 12 consecutive hours)
    const consecutiveRule = dailyOvertimeSuppressed ? undefined : jurisdiction.consecutiveHoursRule;
    const afterConsecutive = consecutiveRule
      ? this.applyConsecutiveHoursRule(dailyClassified, consecutiveRule, auditEntries)
      : dailyClassified;

    // 6. Apply weekly straight-time overtime cap without pyramiding daily/7th-day OT
    const finalSlices: ClassifiedSlice[] = [];
    const weeklyStraightTimeMinutes = new Map<string, number>();
    const workedHolidayAtPremium = new Decimal(holiday.workedHolidayMultiplier).gte('1.5');

    for (const slice of afterConsecutive) {
      if (slice.category === 'HOLIDAY_UNWORKED') {
        if (holiday.unworkedHolidayCountsTowardOvertime) {
          const prev = weeklyStraightTimeMinutes.get(slice.workweekKey) ?? 0;
          weeklyStraightTimeMinutes.set(slice.workweekKey, prev + slice.minutes);
        }
        finalSlices.push(slice);
        continue;
      }

      if (slice.category === 'PTO') {
        if (holiday.ptoCountsTowardOvertime) {
          const prev = weeklyStraightTimeMinutes.get(slice.workweekKey) ?? 0;
          weeklyStraightTimeMinutes.set(slice.workweekKey, prev + slice.minutes);
        }
        finalSlices.push(slice);
        continue;
      }

      if (slice.category !== 'REGULAR') {
        // Already classified at daily OT, daily DT, or 7th-day OT/DT -> never pyramid into weekly OT
        finalSlices.push(slice);
        continue;
      }

      // In NON_PYRAMIDING mode, worked holiday hours paid at >=1.5x do not count toward weekly OT threshold
      if (
        slice.isHolidayDate &&
        holiday.creditMode === 'NON_PYRAMIDING' &&
        workedHolidayAtPremium
      ) {
        finalSlices.push(slice);
        continue;
      }

      const prevWeekly = weeklyStraightTimeMinutes.get(slice.workweekKey) ?? 0;
      const remainingStraight = Math.max(0, weeklyThresholdMinutes - prevWeekly);

      if (slice.minutes <= remainingStraight) {
        finalSlices.push(slice);
        weeklyStraightTimeMinutes.set(slice.workweekKey, prevWeekly + slice.minutes);
      } else {
        if (remainingStraight > 0) {
          const splitUtc = slice.startUtcMillis + remainingStraight * 60_000;
          finalSlices.push({
            ...slice,
            endUtcMillis: splitUtc,
            minutes: remainingStraight,
          });
          weeklyStraightTimeMinutes.set(slice.workweekKey, prevWeekly + remainingStraight);

          finalSlices.push({
            ...slice,
            startUtcMillis: splitUtc,
            minutes: slice.minutes - remainingStraight,
            category: 'OVERTIME_WEEKLY',
            multiplier: jurisdiction.weeklyOvertimeMultiplier,
            ruleId: jurisdiction.weeklyOvertimeRuleId,
          });
        } else {
          finalSlices.push({
            ...slice,
            category: 'OVERTIME_WEEKLY',
            multiplier: jurisdiction.weeklyOvertimeMultiplier,
            ruleId: jurisdiction.weeklyOvertimeRuleId,
          });
        }
      }
    }

    return {
      slices: finalSlices,
      auditEntries,
    };
  }

  /**
   * Reclassifies straight-time minutes worked beyond `afterMinutes` in one consecutive run of
   * work as overtime, regardless of calendar-day or workday boundaries. Gaps up to
   * `breakToleranceMinutes` (e.g., a duty-free meal period) do not break the run and are not
   * counted. Minutes already at a daily/7th-day premium are left as they are.
   */
  private applyConsecutiveHoursRule(
    slices: readonly ClassifiedSlice[],
    rule: ConsecutiveHoursRule,
    auditEntries: Omit<AuditEntry, 'sequence'>[],
  ): ClassifiedSlice[] {
    const isWorked = (s: ClassifiedSlice): boolean =>
      s.category !== 'HOLIDAY_UNWORKED' && s.category !== 'PTO';
    const order = slices
      .map((slice, index) => ({ slice, index }))
      .filter(({ slice }) => isWorked(slice))
      .sort(
        (a, b) =>
          a.slice.startUtcMillis - b.slice.startUtcMillis ||
          a.slice.endUtcMillis - b.slice.endUtcMillis ||
          a.index - b.index,
      );

    const replacements = new Map<number, ClassifiedSlice[]>();
    const triggered = new Map<string, { workweekKey: string; localDate: string; minutes: number }>();
    let runMinutes = 0;
    let prevEnd: number | undefined;

    for (const { slice, index } of order) {
      if (
        prevEnd === undefined ||
        slice.startUtcMillis - prevEnd > rule.breakToleranceMinutes * 60_000
      ) {
        runMinutes = 0;
      }
      const before = runMinutes;
      runMinutes += slice.minutes;
      prevEnd = Math.max(prevEnd ?? slice.endUtcMillis, slice.endUtcMillis);

      if (slice.category !== 'REGULAR' || runMinutes <= rule.afterMinutes) continue;

      const straightMinutes = Math.max(0, rule.afterMinutes - before);
      const otMinutes = slice.minutes - straightMinutes;
      const splitUtc = slice.startUtcMillis + straightMinutes * 60_000;
      const parts: ClassifiedSlice[] = [];
      if (straightMinutes > 0) {
        parts.push({ ...slice, endUtcMillis: splitUtc, minutes: straightMinutes });
      }
      parts.push({
        ...slice,
        startUtcMillis: splitUtc,
        minutes: otMinutes,
        category: rule.category,
        multiplier: rule.multiplier,
        ruleId: rule.ruleId,
      });
      replacements.set(index, parts);

      const key = `${slice.workweekKey}::${slice.localDate}`;
      const t = triggered.get(key);
      if (t) {
        t.minutes += otMinutes;
      } else {
        triggered.set(key, {
          workweekKey: slice.workweekKey,
          localDate: slice.localDate,
          minutes: otMinutes,
        });
      }
    }

    for (const [, t] of [...triggered.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      auditEntries.push({
        ruleId: rule.ruleId,
        category: 'POLICY_DECISION',
        workweekKey: t.workweekKey,
        localDate: t.localDate,
        explanation: `Consecutive-hours overtime: ${t.minutes / 60}h on ${t.localDate} worked after ${rule.afterMinutes / 60} consecutive hours, paid at ${rule.multiplier}x.`,
        metadata: { overtimeMinutes: t.minutes, afterMinutes: rule.afterMinutes },
      });
    }

    if (replacements.size === 0) return [...slices];
    return slices.flatMap((slice, index) => replacements.get(index) ?? [slice]);
  }

  private resolveConsecutiveDayTargets(
    segments: readonly SegmentedWorkItem[],
    policy: PolicyConfig,
    auditEntries: Omit<AuditEntry, 'sequence'>[],
  ): Set<string> {
    const targets = new Set<string>();
    const rule = policy.jurisdiction.consecutiveDayRule;
    if (!rule) return targets;

    // Group worked minutes per workweek and localDate
    const weekDayMinutes = new Map<string, Map<string, number>>();
    for (const seg of segments) {
      if (seg.kind !== 'WORKED' || seg.minutes <= 0) continue;
      let dayMap = weekDayMinutes.get(seg.workweekKey);
      if (!dayMap) {
        dayMap = new Map<string, number>();
        weekDayMinutes.set(seg.workweekKey, dayMap);
      }
      dayMap.set(seg.localDate, (dayMap.get(seg.localDate) ?? 0) + seg.minutes);
    }

    for (const [workweekKey, dayMap] of weekDayMinutes.entries()) {
      const sortedDates = [...dayMap.keys()].sort();
      if (sortedDates.length < rule.consecutiveDayNumber) continue;

      let totalWeekMinutes = 0;
      let maxDailyMinutes = 0;
      for (const mins of dayMap.values()) {
        totalWeekMinutes += mins;
        if (mins > maxDailyMinutes) maxDailyMinutes = mins;
      }

      // Check consecutive date runs
      let streak = 1;
      const qualifyingDates: string[] = [];
      for (let i = 1; i < sortedDates.length; i++) {
        const prevDate = DateTime.fromISO(sortedDates[i - 1]!);
        const currDateStr = sortedDates[i]!;
        if (prevDate.plus({ days: 1 }).toISODate() === currDateStr) {
          streak += 1;
        } else {
          streak = 1;
        }
        if (streak >= rule.consecutiveDayNumber) {
          qualifyingDates.push(currDateStr);
        }
      }

      if (qualifyingDates.length === 0) continue;

      // Check small-schedule exemption (e.g. CA Labor Code §556: <= 30h/wk AND <= 6h/day)
      const weeklyExemptOk =
        rule.exemptIfWeeklyMinutesAtMost !== undefined &&
        totalWeekMinutes <= rule.exemptIfWeeklyMinutesAtMost;
      const dailyExemptOk =
        rule.exemptIfMaxDailyMinutesAtMost === undefined ||
        maxDailyMinutes <= rule.exemptIfMaxDailyMinutesAtMost;

      if (weeklyExemptOk && dailyExemptOk) {
        auditEntries.push({
          ruleId: rule.ruleId,
          category: 'POLICY_DECISION',
          workweekKey,
          explanation: `Consecutive day #${rule.consecutiveDayNumber} overtime exempted under small-schedule threshold (${totalWeekMinutes / 60}h/wk <= ${(rule.exemptIfWeeklyMinutesAtMost ?? 0) / 60}h and max ${maxDailyMinutes / 60}h/day).`,
          metadata: {
            totalWeekMinutes,
            maxDailyMinutes,
            exempted: true,
          },
        });
        continue;
      }

      for (const date of qualifyingDates) {
        targets.add(`${workweekKey}::${date}`);
      }
      auditEntries.push({
        ruleId: rule.ruleId,
        category: 'POLICY_DECISION',
        workweekKey,
        localDate: qualifyingDates[0],
        explanation: `Consecutive day #${rule.consecutiveDayNumber} overtime triggered for ${qualifyingDates.join(', ')}.`,
        metadata: {
          qualifyingDates,
          totalWeekMinutes,
          maxDailyMinutes,
        },
      });
    }

    return targets;
  }

  private resolveUnscheduledAltWorkweekDates(
    segments: readonly SegmentedWorkItem[],
    policy: PolicyConfig,
    auditEntries: Omit<AuditEntry, 'sequence'>[],
  ): Set<string> {
    const targets = new Set<string>();
    const alt = policy.jurisdiction.alternativeWorkweek;
    if (!alt?.enabled || !alt.unscheduledDayTiers?.length) {
      return targets;
    }

    const weekDates = new Map<string, Set<string>>();
    for (const seg of segments) {
      if (seg.kind !== 'WORKED' || seg.minutes <= 0) continue;
      let dates = weekDates.get(seg.workweekKey);
      if (!dates) {
        dates = new Set<string>();
        weekDates.set(seg.workweekKey, dates);
      }
      dates.add(seg.localDate);
    }

    const scheduledWeekdaySet = alt.scheduledDaysOfWeek
      ? new Set(alt.scheduledDaysOfWeek)
      : undefined;

    for (const [workweekKey, dateSet] of weekDates.entries()) {
      const sortedDates = [...dateSet].sort();
      const unscheduledDates: string[] = [];

      if (scheduledWeekdaySet) {
        for (const date of sortedDates) {
          const weekday = DateTime.fromISO(date).weekday;
          if (!scheduledWeekdaySet.has(weekday)) {
            unscheduledDates.push(date);
          }
        }
      } else if (alt.scheduledWorkdaysPerWeek !== undefined) {
        for (let i = alt.scheduledWorkdaysPerWeek; i < sortedDates.length; i++) {
          unscheduledDates.push(sortedDates[i]!);
        }
      }

      if (unscheduledDates.length === 0) continue;

      for (const date of unscheduledDates) {
        targets.add(`${workweekKey}::${date}`);
      }

      auditEntries.push({
        ruleId: alt.ruleId,
        category: 'POLICY_DECISION',
        workweekKey,
        localDate: unscheduledDates[0],
        explanation: `Alternative workweek unscheduled-day overtime triggered for ${unscheduledDates.join(', ')}.`,
        metadata: {
          unscheduledDates,
          scheduledWorkdaysPerWeek: alt.scheduledWorkdaysPerWeek,
          scheduledDaysOfWeek: alt.scheduledDaysOfWeek,
        },
      });
    }

    return targets;
  }

  private applyTiersToSegment(
    seg: SegmentedWorkItem,
    priorMinutes: number,
    sortedTiers: readonly OvertimeTier[],
  ): ClassifiedSlice[] {
    if (sortedTiers.length === 0) {
      return [
        {
          sourceIntervalId: seg.sourceIntervalId,
          workweekKey: seg.workweekKey,
          localDate: seg.localDate,
          startUtcMillis: seg.startUtcMillis,
          endUtcMillis: seg.endUtcMillis,
          minutes: seg.minutes,
          category: 'REGULAR',
          multiplier: '1.0',
          ruleId: 'REGULAR_STRAIGHT_TIME',
          isHolidayDate: seg.isHolidayDate,
          hourlyRateMinor: seg.hourlyRateMinor,
        },
      ];
    }

    const slices: ClassifiedSlice[] = [];
    const segStartMin = priorMinutes;
    const segEndMin = priorMinutes + seg.minutes;

    // Build contiguous bands from [0, Infinity)
    interface Band {
      start: number;
      end: number;
      category: PayCategory;
      multiplier: string;
      ruleId: string;
    }

    const bands: Band[] = [];
    const firstTier = sortedTiers[0]!;
    if (firstTier.afterMinutes > 0) {
      bands.push({
        start: 0,
        end: firstTier.afterMinutes,
        category: 'REGULAR',
        multiplier: '1.0',
        ruleId: 'REGULAR_STRAIGHT_TIME',
      });
    }

    for (let i = 0; i < sortedTiers.length; i++) {
      const tier = sortedTiers[i]!;
      const nextTier = sortedTiers[i + 1];
      bands.push({
        start: tier.afterMinutes,
        end: nextTier ? nextTier.afterMinutes : Number.POSITIVE_INFINITY,
        category: tier.category,
        multiplier: tier.multiplier,
        ruleId: tier.ruleId,
      });
    }

    for (const band of bands) {
      const overlapStart = Math.max(segStartMin, band.start);
      const overlapEnd = Math.min(segEndMin, band.end);
      if (overlapEnd <= overlapStart) continue;

      const offsetMinutes = overlapStart - segStartMin;
      const durationMinutes = overlapEnd - overlapStart;
      const sliceStartUtc = seg.startUtcMillis + offsetMinutes * 60_000;
      const sliceEndUtc = sliceStartUtc + durationMinutes * 60_000;

      slices.push({
        sourceIntervalId: seg.sourceIntervalId,
        workweekKey: seg.workweekKey,
        localDate: seg.localDate,
        startUtcMillis: sliceStartUtc,
        endUtcMillis: sliceEndUtc,
        minutes: durationMinutes,
        category: band.category,
        multiplier: band.multiplier,
        ruleId: band.ruleId,
        isHolidayDate: seg.isHolidayDate,
        hourlyRateMinor: seg.hourlyRateMinor,
      });
    }

    return slices;
  }
}
