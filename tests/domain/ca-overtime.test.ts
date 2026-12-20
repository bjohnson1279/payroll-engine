import { describe, expect, it } from 'vitest';
import {
  createPolicyConfig,
  Money,
  PayrollEngine,
  Timecard,
  US_CA_JURISDICTION,
  WorkInterval,
} from '../../src/domain/index.js';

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
    jurisdiction: US_CA_JURISDICTION,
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
});
