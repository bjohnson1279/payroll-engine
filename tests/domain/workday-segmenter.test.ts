import { describe, expect, it } from 'vitest';
import {
  createPolicyRuleSet,
  US_CA_JURISDICTION,
  US_NV_JURISDICTION,
  WorkdaySegmenter,
  WorkInterval,
} from '../../src/domain/index.js';

describe('WorkdaySegmenter (Calendar Midnight, Rolling 24h & DST Normalization)', () => {
  const segmenter = new WorkdaySegmenter();

  it('preserves exact elapsed minutes across US DST fall-back (25-hour local day)', () => {
    // 2026-11-01 is US DST fall-back in America/Los_Angeles (2:00 AM PDT -> 1:00 AM PST)
    // 00:00 PDT (07:00Z) to 05:00 PST (13:00Z) = 6 actual elapsed hours (360 minutes)
    const interval = WorkInterval.create({
      id: 'dst-fallback',
      startUtc: '2026-11-01T07:00:00Z',
      endUtc: '2026-11-01T13:00:00Z',
      timezone: 'America/Los_Angeles',
      kind: 'WORKED',
    });

    const policy = createPolicyRuleSet({
      jurisdiction: US_CA_JURISDICTION,
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/Los_Angeles' },
    });

    const segments = segmenter.segment([interval], policy);
    expect(segments).toHaveLength(1);
    expect(segments[0]?.localDate).toBe('2026-11-01');
    expect(segments[0]?.minutes).toBe(360);
    expect(segments[0]?.workdayWindowKey).toBe('2026-11-01');
  });

  it('splits shifts across a non-midnight workweek start hour boundary', () => {
    // Workweek starts Monday 06:00 PDT (2026-07-06 13:00Z)
    // Shift: Mon 04:00 PDT (11:00Z) to Mon 10:00 PDT (17:00Z) = 6h
    // 04:00-06:00 (2h) belongs to prior workweek (2026-06-29), 06:00-10:00 (4h) to new workweek (2026-07-06)
    const interval = WorkInterval.create({
      id: 'week-cross',
      startUtc: '2026-07-06T11:00:00Z',
      endUtc: '2026-07-06T17:00:00Z',
      timezone: 'America/Los_Angeles',
      kind: 'WORKED',
    });

    const policy = createPolicyRuleSet({
      jurisdiction: US_CA_JURISDICTION,
      workweek: { startDayOfWeek: 1, startHourLocal: 6, timezone: 'America/Los_Angeles' },
    });

    const segments = segmenter.segment([interval], policy);
    expect(segments).toHaveLength(2);
    expect(segments[0]?.workweekKey).toBe('2026-06-29');
    expect(segments[0]?.minutes).toBe(120);
    expect(segments[1]?.workweekKey).toBe('2026-07-06');
    expect(segments[1]?.minutes).toBe(240);
  });

  it('anchors rolling 24h windows at shift start and splits straddling next-day shifts', () => {
    const policy = createPolicyRuleSet({
      jurisdiction: US_NV_JURISDICTION,
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/Los_Angeles' },
    });

    const s1 = WorkInterval.create({
      id: 's1',
      startUtc: '2026-07-06T15:00:00Z', // Mon 08:00 PDT -> window ends Tue 15:00Z
      endUtc: '2026-07-06T23:00:00Z',
      timezone: 'America/Los_Angeles',
      kind: 'WORKED',
    });
    const s2 = WorkInterval.create({
      id: 's2',
      startUtc: '2026-07-07T13:00:00Z', // Tue 06:00 PDT -> 2h inside s1 window, 6h in new window
      endUtc: '2026-07-07T21:00:00Z',
      timezone: 'America/Los_Angeles',
      kind: 'WORKED',
    });

    const segments = segmenter.segment([s1, s2], policy);
    expect(segments).toHaveLength(3);
    expect(segments[0]?.workdayWindowKey).toBe(segments[1]?.workdayWindowKey);
    expect(segments[1]?.minutes).toBe(120);
    expect(segments[2]?.workdayWindowKey).not.toBe(segments[0]?.workdayWindowKey);
    expect(segments[2]?.minutes).toBe(360);
  });
});
