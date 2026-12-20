import { describe, expect, it } from 'vitest';
import {
  createPolicyConfig,
  Money,
  PayrollEngine,
  Timecard,
  US_FLSA_JURISDICTION,
  WorkInterval,
} from '../../src/domain/index.js';

function makeUtcShift(
  id: string,
  startUtc: string,
  endUtc: string,
  kind: 'WORKED' | 'UNWORKED_HOLIDAY' = 'WORKED',
): WorkInterval {
  return WorkInterval.create({
    id,
    startUtc,
    endUtc,
    timezone: 'America/New_York',
    kind,
  });
}

describe('Employer Holiday Policies & Credit / Anti-Double-Counting Rules', () => {
  const engine = new PayrollEngine();

  it('excludes unworked holiday hours from weekly OT threshold', () => {
    // Mon 2026-07-06: 8h UNWORKED_HOLIDAY
    // Tue-Fri: 4 * 9h = 36h WORKED
    // Total paid = 44h, but worked = 36h <= 40h -> 0 weekly OT
    const policy = createPolicyConfig({
      jurisdiction: US_FLSA_JURISDICTION,
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/New_York' },
      holiday: {
        holidayDates: ['2026-07-06'],
        unworkedHolidayCountsTowardOvertime: false,
        unworkedHolidayIncludedInRegularRate: false,
        workedHolidayMultiplier: '1.5',
        creditMode: 'NON_PYRAMIDING',
      },
    });

    const timecard = Timecard.create({
      id: 'tc-hol-unworked',
      employeeId: 'emp-hol-1',
      hourlyRate: Money.fromMinorUnits(2000, 'USD'),
      intervals: [
        makeUtcShift('mon-hol', '2026-07-06T13:00:00Z', '2026-07-06T21:00:00Z', 'UNWORKED_HOLIDAY'),
        makeUtcShift('tue', '2026-07-07T13:00:00Z', '2026-07-07T22:00:00Z'),
        makeUtcShift('wed', '2026-07-08T13:00:00Z', '2026-07-08T22:00:00Z'),
        makeUtcShift('thu', '2026-07-09T13:00:00Z', '2026-07-09T22:00:00Z'),
        makeUtcShift('fri', '2026-07-10T13:00:00Z', '2026-07-10T22:00:00Z'),
      ],
    });

    const stmt = engine.calculate(timecard, policy);
    expect(stmt.totalsByCategory['HOLIDAY_UNWORKED']?.minutes).toBe(480);
    expect(stmt.totalsByCategory['REGULAR']?.minutes).toBe(2160); // 36h
    expect(stmt.totalsByCategory['OVERTIME_WEEKLY']).toBeUndefined();
    expect(stmt.totalWorkedMinutes).toBe(2160);
    expect(stmt.totalUnworkedHolidayMinutes).toBe(480);
    // 44h * $20 = $880.00
    expect(stmt.grossPay.minorUnits).toBe(88000);
  });

  it('prevents double-counting in NON_PYRAMIDING mode when working a holiday plus 40 regular hours', () => {
    // Mon (holiday): 8h WORKED -> paid @ 1.5x HOLIDAY_WORKED
    // Tue-Sat: 5 * 8h = 40h WORKED -> all 40h are REGULAR (since holiday 8h paid @ 1.5x doesn't pyramid into weekly OT)
    const policy = createPolicyConfig({
      jurisdiction: US_FLSA_JURISDICTION,
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/New_York' },
      holiday: {
        holidayDates: ['2026-07-06'],
        workedHolidayMultiplier: '1.5',
        creditMode: 'NON_PYRAMIDING',
      },
    });

    const timecard = Timecard.create({
      id: 'tc-hol-nonpyramid',
      employeeId: 'emp-hol-2',
      hourlyRate: Money.fromMinorUnits(2000, 'USD'),
      intervals: [
        makeUtcShift('mon', '2026-07-06T13:00:00Z', '2026-07-06T21:00:00Z'),
        makeUtcShift('tue', '2026-07-07T13:00:00Z', '2026-07-07T21:00:00Z'),
        makeUtcShift('wed', '2026-07-08T13:00:00Z', '2026-07-08T21:00:00Z'),
        makeUtcShift('thu', '2026-07-09T13:00:00Z', '2026-07-09T21:00:00Z'),
        makeUtcShift('fri', '2026-07-10T13:00:00Z', '2026-07-10T21:00:00Z'),
        makeUtcShift('sat', '2026-07-11T13:00:00Z', '2026-07-11T21:00:00Z'),
      ],
    });

    const stmt = engine.calculate(timecard, policy);
    expect(stmt.totalsByCategory['HOLIDAY_WORKED']?.minutes).toBe(480); // 8h @ 1.5x
    expect(stmt.totalsByCategory['REGULAR']?.minutes).toBe(2400); // 40h @ 1.0x
    expect(stmt.totalsByCategory['OVERTIME_WEEKLY']).toBeUndefined();
    // 8*30 + 40*20 = 240 + 800 = $1040.00
    expect(stmt.grossPay.minorUnits).toBe(104000);
  });

  it('emits an explicit HOLIDAY_CREDIT_OFFSET line in OFFSET_WEEKLY_OT mode (FLSA §7(e)(6)/§7(h) style)', () => {
    // Mon (holiday): 8h WORKED @ 1.5x (extra premium = 8 * $10 = $80)
    // Tue-Sat: 5 * 8h = 40h WORKED -> total 48h worked => Sat 8h triggers OVERTIME_WEEKLY @ 1.5x (weekly OT premium = 8 * $10 = $80)
    // Credit offset = -$80.00 -> net gross = 8*30 + 32*20 + 8*30 - 80 = 240 + 640 + 240 - 80 = $1040.00
    const policy = createPolicyConfig({
      jurisdiction: US_FLSA_JURISDICTION,
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/New_York' },
      holiday: {
        holidayDates: ['2026-07-06'],
        workedHolidayMultiplier: '1.5',
        creditMode: 'OFFSET_WEEKLY_OT',
      },
    });

    const timecard = Timecard.create({
      id: 'tc-hol-offset',
      employeeId: 'emp-hol-3',
      hourlyRate: Money.fromMinorUnits(2000, 'USD'),
      intervals: [
        makeUtcShift('mon', '2026-07-06T13:00:00Z', '2026-07-06T21:00:00Z'),
        makeUtcShift('tue', '2026-07-07T13:00:00Z', '2026-07-07T21:00:00Z'),
        makeUtcShift('wed', '2026-07-08T13:00:00Z', '2026-07-08T21:00:00Z'),
        makeUtcShift('thu', '2026-07-09T13:00:00Z', '2026-07-09T21:00:00Z'),
        makeUtcShift('fri', '2026-07-10T13:00:00Z', '2026-07-10T21:00:00Z'),
        makeUtcShift('sat', '2026-07-11T13:00:00Z', '2026-07-11T21:00:00Z'),
      ],
    });

    const stmt = engine.calculate(timecard, policy);
    expect(stmt.totalsByCategory['HOLIDAY_WORKED']?.minutes).toBe(480);
    expect(stmt.totalsByCategory['OVERTIME_WEEKLY']?.minutes).toBe(480);
    expect(stmt.totalsByCategory['HOLIDAY_CREDIT_OFFSET']?.amountMinor).toBe(-8000);
    expect(stmt.grossPay.minorUnits).toBe(104000);
  });

  it('stacks worked holiday premium and weekly OT when creditMode is STACK', () => {
    const policy = createPolicyConfig({
      jurisdiction: US_FLSA_JURISDICTION,
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/New_York' },
      holiday: {
        holidayDates: ['2026-07-06'],
        workedHolidayMultiplier: '1.5',
        creditMode: 'STACK',
      },
    });

    const timecard = Timecard.create({
      id: 'tc-hol-stack',
      employeeId: 'emp-hol-4',
      hourlyRate: Money.fromMinorUnits(2000, 'USD'),
      intervals: [
        makeUtcShift('mon', '2026-07-06T13:00:00Z', '2026-07-06T21:00:00Z'),
        makeUtcShift('tue', '2026-07-07T13:00:00Z', '2026-07-07T21:00:00Z'),
        makeUtcShift('wed', '2026-07-08T13:00:00Z', '2026-07-08T21:00:00Z'),
        makeUtcShift('thu', '2026-07-09T13:00:00Z', '2026-07-09T21:00:00Z'),
        makeUtcShift('fri', '2026-07-10T13:00:00Z', '2026-07-10T21:00:00Z'),
        makeUtcShift('sat', '2026-07-11T13:00:00Z', '2026-07-11T21:00:00Z'),
      ],
    });

    const stmt = engine.calculate(timecard, policy);
    expect(stmt.totalsByCategory['HOLIDAY_WORKED']?.minutes).toBe(480);
    expect(stmt.totalsByCategory['OVERTIME_WEEKLY']?.minutes).toBe(480);
    expect(stmt.totalsByCategory['HOLIDAY_CREDIT_OFFSET']).toBeUndefined();
    // 8*30 + 32*20 + 8*30 = $1120.00
    expect(stmt.grossPay.minorUnits).toBe(112000);
  });

  it('caps OFFSET_WEEKLY_OT credit at weekly OT premium owed when worked holiday is 2.0x or 2.5x', () => {
    const policy25x = createPolicyConfig({
      jurisdiction: US_FLSA_JURISDICTION,
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/New_York' },
      holiday: {
        holidayDates: ['2026-07-06'],
        workedHolidayMultiplier: '2.5',
        creditTowardOvertime: true, // maps to OFFSET_WEEKLY_OT
      },
    });

    // Mon (holiday): 8h @ 2.5x = $400 (extra premium = 8 * 1.5 * $20 = $240)
    // Tue-Sat: 5 * 8h = 40h -> 32h REG ($640) + 8h OVERTIME_WEEKLY @ 1.5x ($240, weekly OT premium = $80)
    // Credit offset capped at -$80.00 (never claws back excess holiday pay) -> net = 400 + 640 + 240 - 80 = $1200.00
    const timecard = Timecard.create({
      id: 'tc-hol-25x-offset',
      employeeId: 'emp-hol-5',
      hourlyRate: Money.fromMinorUnits(2000, 'USD'),
      intervals: [
        makeUtcShift('mon', '2026-07-06T13:00:00Z', '2026-07-06T21:00:00Z'),
        makeUtcShift('tue', '2026-07-07T13:00:00Z', '2026-07-07T21:00:00Z'),
        makeUtcShift('wed', '2026-07-08T13:00:00Z', '2026-07-08T21:00:00Z'),
        makeUtcShift('thu', '2026-07-09T13:00:00Z', '2026-07-09T21:00:00Z'),
        makeUtcShift('fri', '2026-07-10T13:00:00Z', '2026-07-10T21:00:00Z'),
        makeUtcShift('sat', '2026-07-11T13:00:00Z', '2026-07-11T21:00:00Z'),
      ],
    });

    const stmt = engine.calculate(timecard, policy25x);
    expect(stmt.totalsByCategory['HOLIDAY_WORKED']?.amountMinor).toBe(40000);
    expect(stmt.totalsByCategory['HOLIDAY_CREDIT_OFFSET']?.amountMinor).toBe(-8000);
    expect(stmt.grossPay.minorUnits).toBe(120000);
  });
});
