import { describe, expect, it } from 'vitest';
import { DomainValidationError, WorkInterval } from '../../src/domain/index.js';

describe('WorkInterval value object', () => {
  it('validates UTC timestamps, positive duration, and valid IANA timezone', () => {
    expect(() =>
      WorkInterval.create({
        id: 'bad-tz',
        startUtc: '2026-07-06T16:00:00Z',
        endUtc: '2026-07-07T00:00:00Z',
        timezone: 'Mars/Olympus_Mons',
        kind: 'WORKED',
      }),
    ).toThrow(DomainValidationError);

    expect(() =>
      WorkInterval.create({
        id: 'bad-order',
        startUtc: '2026-07-06T16:00:00Z',
        endUtc: '2026-07-06T15:00:00Z',
        timezone: 'America/Los_Angeles',
        kind: 'WORKED',
      }),
    ).toThrow(DomainValidationError);
  });

  it('splits an overnight shift across local calendar midnight in IANA timezone', () => {
    // 2026-07-06 22:00 PDT = 2026-07-07T05:00:00Z
    // 2026-07-07 06:00 PDT = 2026-07-07T13:00:00Z
    const interval = WorkInterval.create({
      id: 'overnight-1',
      startUtc: '2026-07-07T05:00:00Z',
      endUtc: '2026-07-07T13:00:00Z',
      timezone: 'America/Los_Angeles',
      kind: 'WORKED',
    });

    expect(interval.durationMinutes()).toBe(480);
    const segments = interval.splitByLocalCalendarDay();
    expect(segments).toHaveLength(2);
    expect(segments[0]?.localDate).toBe('2026-07-06');
    expect(segments[0]?.durationMinutes).toBe(120);
    expect(segments[1]?.localDate).toBe('2026-07-07');
    expect(segments[1]?.durationMinutes).toBe(360);
  });

  it('calculates exact elapsed minutes across US DST spring-forward boundary', () => {
    // 2026-03-08 is US DST spring-forward (2:00 AM PST -> 3:00 AM PDT)
    // 00:00 PST (08:00Z) to 05:00 PDT (12:00Z) = 4 actual hours (240 minutes)
    const interval = WorkInterval.create({
      id: 'dst-spring',
      startUtc: '2026-03-08T08:00:00Z',
      endUtc: '2026-03-08T12:00:00Z',
      timezone: 'America/Los_Angeles',
      kind: 'WORKED',
    });

    expect(interval.durationMinutes()).toBe(240);
    const segments = interval.splitByLocalCalendarDay();
    expect(segments).toHaveLength(1);
    expect(segments[0]?.localDate).toBe('2026-03-08');
    expect(segments[0]?.durationMinutes).toBe(240);
  });
});
