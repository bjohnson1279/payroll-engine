import { describe, expect, it } from 'vitest';
import {
  createPolicyConfig,
  Money,
  NV_4X10_ALTERNATIVE_WORKWEEK,
  PayrollEngine,
  Timecard,
  US_NV_JURISDICTION,
  withAlternativeWorkweek,
  withMidnightResetToggle,
  WorkInterval,
} from '../../src/domain/index.js';

describe('US-NV Rolling 24-Hour Workday & Wage-Threshold Overtime', () => {
  const engine = new PayrollEngine();
  const policy = createPolicyConfig({
    jurisdiction: US_NV_JURISDICTION,
    workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/Los_Angeles' },
  });

  it('triggers daily OT on rolling 24h window overlap when wage is below 1.5x NV min wage ($18.00/hr)', () => {
    // Shift 1: Mon 2026-07-06 08:00-16:00 PDT (15:00Z-23:00Z) -> 8h Regular (opens 24h window until Tue 08:00 PDT / 15:00Z)
    // Shift 2: Tue 2026-07-07 06:00-14:00 PDT (13:00Z-21:00Z) ->
    //   06:00-08:00 (2h) falls INSIDE Shift 1's rolling 24h window -> 2h OVERTIME_DAILY @ 1.5x
    //   08:00-14:00 (6h) opens new 24h window -> 6h REGULAR @ 1.0x
    const timecard = Timecard.create({
      id: 'tc-nv-low-wage',
      employeeId: 'emp-nv-1',
      hourlyRate: Money.fromMinorUnits(1600, 'USD'), // $16/hr < $18/hr threshold
      intervals: [
        WorkInterval.create({
          id: 'nv-s1',
          startUtc: '2026-07-06T15:00:00Z',
          endUtc: '2026-07-06T23:00:00Z',
          timezone: 'America/Los_Angeles',
          kind: 'WORKED',
        }),
        WorkInterval.create({
          id: 'nv-s2',
          startUtc: '2026-07-07T13:00:00Z',
          endUtc: '2026-07-07T21:00:00Z',
          timezone: 'America/Los_Angeles',
          kind: 'WORKED',
        }),
      ],
    });

    const stmt = engine.calculate(timecard, policy);
    expect(stmt.totalsByCategory['REGULAR']?.minutes).toBe(840); // 14h
    expect(stmt.totalsByCategory['OVERTIME_DAILY']?.minutes).toBe(120); // 2h overlap
    // 14*16 + 2*24 = 224 + 48 = $272.00
    expect(stmt.grossPay.minorUnits).toBe(27200);
    expect(
      stmt.auditTrail.some((a) => a.ruleId === 'NV_WAGE_THRESHOLD_1_5X_MIN_WAGE'),
    ).toBe(true);
  });

  it('suppresses NV daily OT when hourly wage is at or above 1.5x NV min wage ($18.00/hr) and still applies weekly >40h OT', () => {
    // Same overlapping shifts + more shifts totaling 42h in the week at $20/hr (>= $18/hr)
    const timecard = Timecard.create({
      id: 'tc-nv-high-wage',
      employeeId: 'emp-nv-2',
      hourlyRate: Money.fromMinorUnits(2000, 'USD'), // $20/hr >= $18/hr threshold
      intervals: [
        WorkInterval.create({
          id: 'nv-h1',
          startUtc: '2026-07-06T15:00:00Z',
          endUtc: '2026-07-07T01:00:00Z', // 10h
          timezone: 'America/Los_Angeles',
          kind: 'WORKED',
        }),
        WorkInterval.create({
          id: 'nv-h2',
          startUtc: '2026-07-07T13:00:00Z', // overlaps 24h window
          endUtc: '2026-07-07T23:00:00Z', // 10h
          timezone: 'America/Los_Angeles',
          kind: 'WORKED',
        }),
        WorkInterval.create({
          id: 'nv-h3',
          startUtc: '2026-07-08T15:00:00Z',
          endUtc: '2026-07-09T01:00:00Z', // 10h
          timezone: 'America/Los_Angeles',
          kind: 'WORKED',
        }),
        WorkInterval.create({
          id: 'nv-h4',
          startUtc: '2026-07-09T15:00:00Z',
          endUtc: '2026-07-10T03:00:00Z', // 12h
          timezone: 'America/Los_Angeles',
          kind: 'WORKED',
        }),
      ],
    });

    const stmt = engine.calculate(timecard, policy);
    expect(stmt.totalsByCategory['OVERTIME_DAILY']).toBeUndefined();
    expect(stmt.totalsByCategory['REGULAR']?.minutes).toBe(2400); // 40h
    expect(stmt.totalsByCategory['OVERTIME_WEEKLY']?.minutes).toBe(120); // 2h
    // 40*20 + 2*30 = $860.00
    expect(stmt.grossPay.minorUnits).toBe(86000);
  });

  it('enforces exact $17.99 vs $18.00/hr NV wage threshold boundary', () => {
    const shift = WorkInterval.create({
      id: 'nv-10h',
      startUtc: '2026-07-06T15:00:00Z',
      endUtc: '2026-07-07T01:00:00Z', // 10h
      timezone: 'America/Los_Angeles',
      kind: 'WORKED',
    });

    const below = engine.calculate(
      Timecard.create({
        id: 'tc-nv-1799',
        employeeId: 'emp-nv-3',
        hourlyRate: Money.fromMinorUnits(1799, 'USD'), // $17.99/hr < $18.00/hr
        intervals: [shift],
      }),
      policy,
    );
    expect(below.totalsByCategory['REGULAR']?.minutes).toBe(480);
    expect(below.totalsByCategory['OVERTIME_DAILY']?.minutes).toBe(120);

    const exact = engine.calculate(
      Timecard.create({
        id: 'tc-nv-1800',
        employeeId: 'emp-nv-3',
        hourlyRate: Money.fromMinorUnits(1800, 'USD'), // $18.00/hr == threshold -> exempt
        intervals: [shift],
      }),
      policy,
    );
    expect(exact.totalsByCategory['REGULAR']?.minutes).toBe(600);
    expect(exact.totalsByCategory['OVERTIME_DAILY']).toBeUndefined();
  });

  it('supports midnight-reset toggle contrasting CALENDAR_WORKDAY vs ROLLING_24H on overlapping shifts', () => {
    const midnightPolicy = createPolicyConfig({
      jurisdiction: withMidnightResetToggle(US_NV_JURISDICTION, true),
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/Los_Angeles' },
    });

    // Same Mon 08:00-16:00 + Tue 06:00-14:00 shifts at $16/hr (< $18/hr)
    // Under ROLLING_24H: 14h REG + 2h Daily OT; under CALENDAR_WORKDAY (midnight reset): 16h REG + 0 Daily OT
    const tc = Timecard.create({
      id: 'tc-nv-midnight-toggle',
      employeeId: 'emp-nv-4',
      hourlyRate: Money.fromMinorUnits(1600, 'USD'),
      intervals: [
        WorkInterval.create({
          id: 'nv-m1',
          startUtc: '2026-07-06T15:00:00Z',
          endUtc: '2026-07-06T23:00:00Z',
          timezone: 'America/Los_Angeles',
          kind: 'WORKED',
        }),
        WorkInterval.create({
          id: 'nv-m2',
          startUtc: '2026-07-07T13:00:00Z',
          endUtc: '2026-07-07T21:00:00Z',
          timezone: 'America/Los_Angeles',
          kind: 'WORKED',
        }),
      ],
    });

    const stmt = engine.calculate(tc, midnightPolicy);
    expect(stmt.totalsByCategory['REGULAR']?.minutes).toBe(960); // 16h
    expect(stmt.totalsByCategory['OVERTIME_DAILY']).toBeUndefined();
    expect(stmt.grossPay.minorUnits).toBe(25600); // 16 * $16
  });

  it('supports NV 4/10 mutual agreement opt-out for sub-threshold hourly wages', () => {
    const nv4x10Policy = createPolicyConfig({
      jurisdiction: withAlternativeWorkweek(US_NV_JURISDICTION, NV_4X10_ALTERNATIVE_WORKWEEK),
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/Los_Angeles' },
    });

    // 4 x 10h shifts at $16/hr (< $18/hr) -> 40h REGULAR, 0 Daily OT
    const tc = Timecard.create({
      id: 'tc-nv-4x10',
      employeeId: 'emp-nv-5',
      hourlyRate: Money.fromMinorUnits(1600, 'USD'),
      intervals: [
        WorkInterval.create({
          id: 'd1',
          startUtc: '2026-07-06T15:00:00Z',
          endUtc: '2026-07-07T01:00:00Z', // 10h
          timezone: 'America/Los_Angeles',
          kind: 'WORKED',
        }),
        WorkInterval.create({
          id: 'd2',
          startUtc: '2026-07-07T15:00:00Z',
          endUtc: '2026-07-08T01:00:00Z', // 10h
          timezone: 'America/Los_Angeles',
          kind: 'WORKED',
        }),
        WorkInterval.create({
          id: 'd3',
          startUtc: '2026-07-08T15:00:00Z',
          endUtc: '2026-07-09T01:00:00Z', // 10h
          timezone: 'America/Los_Angeles',
          kind: 'WORKED',
        }),
        WorkInterval.create({
          id: 'd4',
          startUtc: '2026-07-09T15:00:00Z',
          endUtc: '2026-07-10T01:00:00Z', // 10h
          timezone: 'America/Los_Angeles',
          kind: 'WORKED',
        }),
      ],
    });

    const stmt = engine.calculate(tc, nv4x10Policy);
    expect(stmt.totalsByCategory['REGULAR']?.minutes).toBe(2400); // 40h
    expect(stmt.totalsByCategory['OVERTIME_DAILY']).toBeUndefined();
    expect(stmt.grossPay.minorUnits).toBe(64000); // 40 * $16
    expect(stmt.auditTrail.some((e) => e.ruleId === 'NV_ALT_WORKWEEK_4X10_AGREEMENT')).toBe(true);
  });
});
