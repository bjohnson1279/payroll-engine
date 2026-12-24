import { describe, expect, it } from 'vitest';
import {
  applyJurisdictionOverrides,
  CA_4X10_ALTERNATIVE_WORKWEEK,
  createPolicyConfig,
  Money,
  PayrollEngine,
  Timecard,
  US_CA_JURISDICTION,
  withAlternativeWorkweek,
  WorkInterval,
} from '../../src/domain/index.js';

// These cases use unbroken shifts to test overtime alone; see ca-shift-premiums.test.ts for meal premiums.
const CA_OVERTIME_ONLY = applyJurisdictionOverrides(US_CA_JURISDICTION, {
  overrideId: 'OVERTIME_ONLY',
  shiftPremiums: { mealPeriod: null },
});

function makeLocalPdtInterval(
  id: string,
  date: string,
  startHour: number,
  durationHours: number,
): WorkInterval {
  // July 2026 is PDT (UTC-7)
  const startUtcMs = Date.UTC(
    Number(date.slice(0, 4)),
    Number(date.slice(5, 7)) - 1,
    Number(date.slice(8, 10)),
    startHour + 7,
    0,
    0,
  );
  const endUtcMs = startUtcMs + durationHours * 60 * 60 * 1000;
  return WorkInterval.create({
    id,
    startUtc: new Date(startUtcMs).toISOString(),
    endUtc: new Date(endUtcMs).toISOString(),
    timezone: 'America/Los_Angeles',
    kind: 'WORKED',
  });
}

describe('US-CA Overtime Rules (data-driven policy)', () => {
  const engine = new PayrollEngine();
  const policy = createPolicyConfig({
    jurisdiction: CA_OVERTIME_ONLY,
    workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/Los_Angeles' },
  });

  it('splits a 14-hour CA workday into 8h regular, 4h daily OT (1.5x), and 2h double-time (2.0x)', () => {
    const timecard = Timecard.create({
      id: 'tc-ca-14h',
      employeeId: 'emp-ca-1',
      hourlyRate: Money.fromMinorUnits(2000, 'USD'), // $20/hr
      intervals: [makeLocalPdtInterval('mon', '2026-07-06', 8, 14)],
    });

    const stmt = engine.calculate(timecard, policy);
    expect(stmt.totalsByCategory['REGULAR']?.minutes).toBe(480);
    expect(stmt.totalsByCategory['OVERTIME_DAILY']?.minutes).toBe(240);
    expect(stmt.totalsByCategory['DOUBLE_TIME_DAILY']?.minutes).toBe(120);

    // 8*20 + 4*30 + 2*40 = 160 + 120 + 80 = $360.00 (36000 minor)
    expect(stmt.grossPay.minorUnits).toBe(36000);
  });

  it('applies 7th consecutive workday rule: first 8h @ 1.5x and >8h @ 2.0x without pyramiding weekly OT', () => {
    // Mon-Sat: 8h/day (48h total -> 40h regular + 8h weekly OT on Saturday)
    // Sun (7th consecutive day): 10h -> 8h @ 1.5x (OVERTIME_7TH_DAY) + 2h @ 2.0x (DOUBLE_TIME_7TH_DAY)
    const dates = [
      '2026-07-06', // Mon
      '2026-07-07', // Tue
      '2026-07-08', // Wed
      '2026-07-09', // Thu
      '2026-07-10', // Fri
      '2026-07-11', // Sat
      '2026-07-12', // Sun (7th consecutive)
    ];

    const intervals = dates.map((d, idx) =>
      makeLocalPdtInterval(`day-${idx + 1}`, d, 8, idx === 6 ? 10 : 8),
    );

    const timecard = Timecard.create({
      id: 'tc-ca-7th',
      employeeId: 'emp-ca-2',
      hourlyRate: Money.fromMinorUnits(2000, 'USD'), // $20/hr
      intervals,
    });

    const stmt = engine.calculate(timecard, policy);
    expect(stmt.totalsByCategory['REGULAR']?.minutes).toBe(2400); // 40h
    expect(stmt.totalsByCategory['OVERTIME_WEEKLY']?.minutes).toBe(480); // 8h (Sat)
    expect(stmt.totalsByCategory['OVERTIME_7TH_DAY']?.minutes).toBe(480); // 8h (Sun)
    expect(stmt.totalsByCategory['DOUBLE_TIME_7TH_DAY']?.minutes).toBe(120); // 2h (Sun)

    // 40*20 + 8*30 + 8*30 + 2*40 = 800 + 240 + 240 + 80 = $1360.00
    expect(stmt.grossPay.minorUnits).toBe(136000);
  });

  it('respects CA 7th-day small-schedule exemption (<=30h/wk and <=6h/day)', () => {
    // 7 consecutive days * 4h/day = 28h total, max 4h/day -> exempt from 7th-day OT
    const dates = [
      '2026-07-06',
      '2026-07-07',
      '2026-07-08',
      '2026-07-09',
      '2026-07-10',
      '2026-07-11',
      '2026-07-12',
    ];
    const intervals = dates.map((d, idx) => makeLocalPdtInterval(`short-${idx + 1}`, d, 9, 4));
    const timecard = Timecard.create({
      id: 'tc-ca-exempt',
      employeeId: 'emp-ca-3',
      hourlyRate: Money.fromMinorUnits(2000, 'USD'),
      intervals,
    });

    const stmt = engine.calculate(timecard, policy);
    expect(stmt.totalsByCategory['REGULAR']?.minutes).toBe(1680); // 28h
    expect(stmt.totalsByCategory['OVERTIME_7TH_DAY']).toBeUndefined();
    expect(stmt.grossPay.minorUnits).toBe(56000); // 28 * $20
  });

  it('does not pyramid daily OT hours into weekly >40h OT', () => {
    // Mon-Fri: 10h/day = 50h total -> each day is 8h REG + 2h Daily OT
    // Total straight-time = 40h, so weekly OT must be 0!
    const dates = ['2026-07-06', '2026-07-07', '2026-07-08', '2026-07-09', '2026-07-10'];
    const intervals = dates.map((d, idx) => makeLocalPdtInterval(`d-${idx + 1}`, d, 8, 10));
    const timecard = Timecard.create({
      id: 'tc-ca-nopyramid',
      employeeId: 'emp-ca-4',
      hourlyRate: Money.fromMinorUnits(2500, 'USD'),
      intervals,
    });

    const stmt = engine.calculate(timecard, policy);
    expect(stmt.totalsByCategory['REGULAR']?.minutes).toBe(2400); // 40h
    expect(stmt.totalsByCategory['OVERTIME_DAILY']?.minutes).toBe(600); // 10h
    expect(stmt.totalsByCategory['OVERTIME_WEEKLY']).toBeUndefined();
  });

  it('pays all hours on 7th consecutive day at 1.5x when <= 8h (no double-time)', () => {
    const dates = [
      '2026-07-06',
      '2026-07-07',
      '2026-07-08',
      '2026-07-09',
      '2026-07-10',
      '2026-07-11',
      '2026-07-12',
    ];
    // Mon-Sat: 7h/day (42h -> 40h REG + 2h Weekly OT), Sun (7th day): 6h -> 6h OVERTIME_7TH_DAY @ 1.5x, 0 DT
    const intervals = dates.map((d, idx) =>
      makeLocalPdtInterval(`d7-${idx + 1}`, d, 8, idx === 6 ? 6 : 7),
    );
    const timecard = Timecard.create({
      id: 'tc-ca-7th-under8',
      employeeId: 'emp-ca-5',
      hourlyRate: Money.fromMinorUnits(2000, 'USD'),
      intervals,
    });

    const stmt = engine.calculate(timecard, policy);
    expect(stmt.totalsByCategory['REGULAR']?.minutes).toBe(2400); // 40h
    expect(stmt.totalsByCategory['OVERTIME_WEEKLY']?.minutes).toBe(120); // 2h
    expect(stmt.totalsByCategory['OVERTIME_7TH_DAY']?.minutes).toBe(360); // 6h
    expect(stmt.totalsByCategory['DOUBLE_TIME_7TH_DAY']).toBeUndefined();
    // 40*20 + 2*30 + 6*30 = 800 + 60 + 180 = $1040.00
    expect(stmt.grossPay.minorUnits).toBe(104000);
  });

  it('supports CA 4/10 alternative workweek: 4x10h is straight-time, >10h is 1.5x, >12h is 2.0x', () => {
    const altPolicy = createPolicyConfig({
      jurisdiction: withAlternativeWorkweek(CA_OVERTIME_ONLY, CA_4X10_ALTERNATIVE_WORKWEEK),
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/Los_Angeles' },
    });

    // 4x10h schedule: 40h REGULAR, 0 OT
    const tc4x10 = Timecard.create({
      id: 'tc-ca-4x10',
      employeeId: 'emp-ca-6',
      hourlyRate: Money.fromMinorUnits(2000, 'USD'),
      intervals: [
        makeLocalPdtInterval('mon', '2026-07-06', 7, 10),
        makeLocalPdtInterval('tue', '2026-07-07', 7, 10),
        makeLocalPdtInterval('wed', '2026-07-08', 7, 10),
        makeLocalPdtInterval('thu', '2026-07-09', 7, 10),
      ],
    });
    const stmt4x10 = engine.calculate(tc4x10, altPolicy);
    expect(stmt4x10.totalsByCategory['REGULAR']?.minutes).toBe(2400); // 40h
    expect(stmt4x10.totalsByCategory['OVERTIME_DAILY']).toBeUndefined();
    expect(stmt4x10.totalsByCategory['OVERTIME_WEEKLY']).toBeUndefined();
    expect(stmt4x10.grossPay.minorUnits).toBe(80000);
    expect(stmt4x10.auditTrail.some((e) => e.ruleId === 'CA_ALT_WORKWEEK_4X10')).toBe(true);

    // 13h shift under CA 4/10: 10h REG + 2h 1.5x + 1h 2.0x
    const tc13h = Timecard.create({
      id: 'tc-ca-4x10-13h',
      employeeId: 'emp-ca-6',
      hourlyRate: Money.fromMinorUnits(2000, 'USD'),
      intervals: [makeLocalPdtInterval('mon', '2026-07-06', 7, 13)],
    });
    const stmt13h = engine.calculate(tc13h, altPolicy);
    expect(stmt13h.totalsByCategory['REGULAR']?.minutes).toBe(600); // 10h
    expect(stmt13h.totalsByCategory['OVERTIME_DAILY']?.minutes).toBe(120); // 2h
    expect(stmt13h.totalsByCategory['DOUBLE_TIME_DAILY']?.minutes).toBe(60); // 1h
    // 10*20 + 2*30 + 1*40 = 200 + 60 + 40 = $300.00
    expect(stmt13h.grossPay.minorUnits).toBe(30000);
  });

  it('enforces CA 4/10 unscheduled workday overtime (1.5x first 8h, 2.0x after 8h) on a 5th worked day', () => {
    const altPolicy = createPolicyConfig({
      jurisdiction: withAlternativeWorkweek(CA_OVERTIME_ONLY, CA_4X10_ALTERNATIVE_WORKWEEK),
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/Los_Angeles' },
    });

    // Mon-Thu: 4x10h scheduled (40h REG), Fri (5th unscheduled day): 10h -> 8h @ 1.5x + 2h @ 2.0x
    const tc5thDay = Timecard.create({
      id: 'tc-ca-4x10-5th-day',
      employeeId: 'emp-ca-7',
      hourlyRate: Money.fromMinorUnits(2000, 'USD'),
      intervals: [
        makeLocalPdtInterval('mon', '2026-07-06', 7, 10),
        makeLocalPdtInterval('tue', '2026-07-07', 7, 10),
        makeLocalPdtInterval('wed', '2026-07-08', 7, 10),
        makeLocalPdtInterval('thu', '2026-07-09', 7, 10),
        makeLocalPdtInterval('fri', '2026-07-10', 7, 10),
      ],
    });

    const stmt = engine.calculate(tc5thDay, altPolicy);
    expect(stmt.totalsByCategory['REGULAR']?.minutes).toBe(2400); // 40h
    expect(stmt.totalsByCategory['OVERTIME_DAILY']?.minutes).toBe(480); // 8h @ 1.5x
    expect(stmt.totalsByCategory['DOUBLE_TIME_DAILY']?.minutes).toBe(120); // 2h @ 2.0x
    expect(stmt.totalsByCategory['OVERTIME_WEEKLY']).toBeUndefined(); // no pyramiding
    // 40*20 + 8*30 + 2*40 = 800 + 240 + 80 = $1120.00
    expect(stmt.grossPay.minorUnits).toBe(112000);
    expect(
      stmt.auditTrail.some((e) => e.ruleId === 'CA_ALT_WORKWEEK_UNSCHEDULED_DAY_OT_8H'),
    ).toBe(true);
    expect(
      stmt.auditTrail.some((e) => e.ruleId === 'CA_ALT_WORKWEEK_UNSCHEDULED_DAY_DT_OVER_8H'),
    ).toBe(true);
  });

  it('enforces CA 4/10 unscheduled workday overtime using explicit scheduledDaysOfWeek even under 40h/week', () => {
    const explicitSchedulePolicy = createPolicyConfig({
      jurisdiction: withAlternativeWorkweek(CA_OVERTIME_ONLY, {
        ...CA_4X10_ALTERNATIVE_WORKWEEK,
        scheduledDaysOfWeek: [1, 2, 3, 4], // Mon-Thu scheduled
      }),
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/Los_Angeles' },
    });

    // Mon-Wed: 3x10h (30h REG), Thu off, Fri (unscheduled weekday 5): 9h -> 8h @ 1.5x + 1h @ 2.0x
    const tc = Timecard.create({
      id: 'tc-ca-4x10-explicit-days',
      employeeId: 'emp-ca-8',
      hourlyRate: Money.fromMinorUnits(2000, 'USD'),
      intervals: [
        makeLocalPdtInterval('mon', '2026-07-06', 7, 10),
        makeLocalPdtInterval('tue', '2026-07-07', 7, 10),
        makeLocalPdtInterval('wed', '2026-07-08', 7, 10),
        makeLocalPdtInterval('fri', '2026-07-10', 7, 9),
      ],
    });

    const stmt = engine.calculate(tc, explicitSchedulePolicy);
    expect(stmt.totalsByCategory['REGULAR']?.minutes).toBe(1800); // 30h
    expect(stmt.totalsByCategory['OVERTIME_DAILY']?.minutes).toBe(480); // 8h @ 1.5x
    expect(stmt.totalsByCategory['DOUBLE_TIME_DAILY']?.minutes).toBe(60); // 1h @ 2.0x
    expect(stmt.totalsByCategory['OVERTIME_WEEKLY']).toBeUndefined();
    // 30*20 + 8*30 + 1*40 = 600 + 240 + 40 = $880.00
    expect(stmt.grossPay.minorUnits).toBe(88000);
  });
});
