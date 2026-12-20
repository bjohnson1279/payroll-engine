import { DateTime, IANAZone } from 'luxon';
import { DomainValidationError, type WorkIntervalKind } from '../types.js';
import type { WorkInterval } from '../value-objects/WorkInterval.js';
import type { PolicyConfig, WorkweekConfig } from '../value-objects/PolicyConfig.js';

export interface SegmentedWorkItem {
  readonly sourceIntervalId: string;
  readonly workweekKey: string;
  readonly localDate: string;
  readonly workdayWindowKey: string;
  readonly startUtcMillis: number;
  readonly endUtcMillis: number;
  readonly minutes: number;
  readonly kind: WorkIntervalKind;
  readonly isHolidayDate: boolean;
  readonly hourlyRateMinor?: number;
}

const MS_PER_24H = 24 * 60 * 60 * 1000;

export function resolveWorkweekStart(utcMillis: number, workweek: WorkweekConfig): DateTime {
  if (!IANAZone.isValidZone(workweek.timezone)) {
    throw new DomainValidationError(`Invalid workweek timezone: "${workweek.timezone}"`);
  }
  const local = DateTime.fromMillis(utcMillis, { zone: workweek.timezone });
  const daysBack = (local.weekday - workweek.startDayOfWeek + 7) % 7;
  let candidate = local.minus({ days: daysBack }).set({
    hour: workweek.startHourLocal,
    minute: 0,
    second: 0,
    millisecond: 0,
  });

  if (local.toMillis() < candidate.toMillis()) {
    candidate = candidate.minus({ days: 7 });
  }
  return candidate;
}

export function resolveWorkweekKey(utcMillis: number, workweek: WorkweekConfig): string {
  const start = resolveWorkweekStart(utcMillis, workweek);
  const isoDate = start.toISODate();
  if (!isoDate) {
    throw new DomainValidationError(
      `Unable to resolve workweekKey for utcMillis=${utcMillis} in timezone="${workweek.timezone}"`,
    );
  }
  return isoDate;
}

export class WorkdaySegmenter {
  segment(intervals: readonly WorkInterval[], policy: PolicyConfig): SegmentedWorkItem[] {
    const holidayDates = new Set(policy.holiday.holidayDates);
    const { workweek, jurisdiction } = policy;

    // Ensure deterministic chronological ordering
    const sorted = [...intervals].sort((a, b) => {
      const startDiff = a.startMillis() - b.startMillis();
      if (startDiff !== 0) return startDiff;
      const endDiff = a.endMillis() - b.endMillis();
      if (endDiff !== 0) return endDiff;
      return a.id.localeCompare(b.id);
    });

    if (jurisdiction.dailyWindowMode === 'ROLLING_24H') {
      return this.segmentRolling24h(sorted, workweek, holidayDates);
    }

    return this.segmentCalendarWorkday(sorted, workweek, holidayDates);
  }

  private segmentCalendarWorkday(
    intervals: readonly WorkInterval[],
    workweek: WorkweekConfig,
    holidayDates: ReadonlySet<string>,
  ): SegmentedWorkItem[] {
    const items: SegmentedWorkItem[] = [];

    for (const interval of intervals) {
      const daySegments = interval.splitByLocalCalendarDay(workweek.timezone);
      for (const seg of daySegments) {
        // Also split if a non-midnight workweek start hour falls strictly inside the segment
        const subSegments = this.splitAtWorkweekBoundary(
          seg.startUtcMillis,
          seg.endUtcMillis,
          workweek,
        );
        for (const sub of subSegments) {
          const localDate = DateTime.fromMillis(sub.startUtcMillis, {
            zone: workweek.timezone,
          }).toISODate()!;
          const workweekKey = resolveWorkweekKey(sub.startUtcMillis, workweek);
          items.push({
            sourceIntervalId: seg.sourceIntervalId,
            workweekKey,
            localDate,
            workdayWindowKey: localDate,
            startUtcMillis: sub.startUtcMillis,
            endUtcMillis: sub.endUtcMillis,
            minutes: (sub.endUtcMillis - sub.startUtcMillis) / 60_000,
            kind: seg.kind,
            isHolidayDate: holidayDates.has(localDate),
            hourlyRateMinor: seg.hourlyRateMinor,
          });
        }
      }
    }

    return items;
  }

  private segmentRolling24h(
    intervals: readonly WorkInterval[],
    workweek: WorkweekConfig,
    holidayDates: ReadonlySet<string>,
  ): SegmentedWorkItem[] {
    const items: SegmentedWorkItem[] = [];
    let activeWindowEndMs: number | null = null;
    let activeWindowKey = '';

    for (const interval of intervals) {
      if (interval.kind !== 'WORKED') {
        // Non-worked intervals (UNWORKED_HOLIDAY, PTO) do not open rolling 24h workday windows
        const daySegments = interval.splitByLocalCalendarDay(workweek.timezone);
        for (const seg of daySegments) {
          const workweekKey = resolveWorkweekKey(seg.startUtcMillis, workweek);
          items.push({
            sourceIntervalId: seg.sourceIntervalId,
            workweekKey,
            localDate: seg.localDate,
            workdayWindowKey: seg.localDate,
            startUtcMillis: seg.startUtcMillis,
            endUtcMillis: seg.endUtcMillis,
            minutes: seg.durationMinutes,
            kind: seg.kind,
            isHolidayDate: holidayDates.has(seg.localDate),
            hourlyRateMinor: seg.hourlyRateMinor,
          });
        }
        continue;
      }

      let cursorMs = interval.startMillis();
      const endMs = interval.endMillis();

      while (cursorMs < endMs) {
        if (activeWindowEndMs === null || cursorMs >= activeWindowEndMs) {
          activeWindowEndMs = cursorMs + MS_PER_24H;
          const anchorIso = DateTime.fromMillis(cursorMs, { zone: 'utc' }).toISO() ?? String(cursorMs);
          activeWindowKey = `ROLLING_24H_${anchorIso}`;
        }

        // Split at the workweek boundary as well as the rolling-window end so weekly
        // overtime is counted in the workweek in which each hour is actually worked.
        // The rolling 24h workday window itself continues across the boundary.
        const nextWorkweekStartMs = resolveWorkweekStart(cursorMs, workweek)
          .plus({ days: 7 })
          .toMillis();
        const segEndMs = Math.min(endMs, activeWindowEndMs, nextWorkweekStartMs);
        const localDate = DateTime.fromMillis(cursorMs, { zone: workweek.timezone }).toISODate()!;
        const workweekKey = resolveWorkweekKey(cursorMs, workweek);

        items.push({
          sourceIntervalId: interval.id,
          workweekKey,
          localDate,
          workdayWindowKey: activeWindowKey,
          startUtcMillis: cursorMs,
          endUtcMillis: segEndMs,
          minutes: (segEndMs - cursorMs) / 60_000,
          kind: interval.kind,
          isHolidayDate: holidayDates.has(localDate),
          hourlyRateMinor: interval.hourlyRateMinor,
        });

        cursorMs = segEndMs;
      }
    }

    return items;
  }

  private splitAtWorkweekBoundary(
    startUtcMillis: number,
    endUtcMillis: number,
    workweek: WorkweekConfig,
  ): Array<{ startUtcMillis: number; endUtcMillis: number }> {
    if (workweek.startHourLocal === 0) {
      return [{ startUtcMillis, endUtcMillis }];
    }

    const result: Array<{ startUtcMillis: number; endUtcMillis: number }> = [];
    let cursor = startUtcMillis;

    while (cursor < endUtcMillis) {
      const currentWeekStart = resolveWorkweekStart(cursor, workweek);
      const nextWeekStartMs = currentWeekStart.plus({ days: 7 }).toMillis();
      const segEnd = nextWeekStartMs < endUtcMillis ? nextWeekStartMs : endUtcMillis;
      result.push({ startUtcMillis: cursor, endUtcMillis: segEnd });
      cursor = segEnd;
    }

    return result;
  }
}
