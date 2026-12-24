import { describe, expect, it } from 'vitest';
import {
  applyJurisdictionOverrides,
  createPolicyConfig,
  Money,
  PayrollEngine,
  Timecard,
  US_CA_JURISDICTION,
  US_FLSA_JURISDICTION,
  WorkInterval,
} from '../../src/domain/index.js';

// These cases use unbroken shifts to test overtime alone; see ca-shift-premiums.test.ts for meal premiums.
const CA_OVERTIME_ONLY = applyJurisdictionOverrides(US_CA_JURISDICTION, {
  overrideId: 'OVERTIME_ONLY',
  shiftPremiums: { mealPeriod: null },
});

function makeUtcShift(
  id: string,
  startUtc: string,
  endUtc: string,
  kind: 'WORKED' | 'UNWORKED_HOLIDAY' = 'WORKED',
  timezone = 'America/New_York',
  hourlyRateMinor?: number,
): WorkInterval {
  return WorkInterval.create({
    id,
    startUtc,
    endUtc,
    timezone,
    kind,
    hourlyRateMinor,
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

  it('does NOT credit against daily/7th-day OT by default, and credits cleanly when enabled without going negative', () => {
    // CA workweek: Mon (holiday) 8h @ 1.5x (extra premium = $80), Tue 10h (8h reg + 2h daily OT, extra = $20)
    // Total worked = 18h (no weekly OT)
    const timecard = Timecard.create({
      id: 'tc-hol-ca-daily',
      employeeId: 'emp-hol-6',
      hourlyRate: Money.fromMinorUnits(2000, 'USD'),
      intervals: [
        makeUtcShift('mon-hol', '2026-07-06T15:00:00Z', '2026-07-06T23:00:00Z', 'WORKED', 'America/Los_Angeles'),
        makeUtcShift('tue-10h', '2026-07-07T15:00:00Z', '2026-07-08T01:00:00Z', 'WORKED', 'America/Los_Angeles'),
      ],
    });

    // Default (creditAgainstDailyOvertime omitted / false): no credit offset applied
    const defaultPolicy = createPolicyConfig({
      jurisdiction: CA_OVERTIME_ONLY,
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/Los_Angeles' },
      holiday: {
        holidayDates: ['2026-07-06'],
        workedHolidayMultiplier: '1.5',
        creditMode: 'OFFSET_WEEKLY_OT',
      },
    });
    const defaultStmt = engine.calculate(timecard, defaultPolicy);
    expect(defaultStmt.totalsByCategory['HOLIDAY_CREDIT_OFFSET']).toBeUndefined();
    // 8*$30 + 8*$20 + 2*$30 = $240 + $160 + $60 = $460.00
    expect(defaultStmt.grossPay.minorUnits).toBe(46000);

    // Enabled creditAgainstDailyOvertime: credits $20 (capped at daily OT premium, never claws back remaining $60)
    const dailyCreditPolicy = createPolicyConfig({
      jurisdiction: CA_OVERTIME_ONLY,
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/Los_Angeles' },
      holiday: {
        holidayDates: ['2026-07-06'],
        workedHolidayMultiplier: '1.5',
        creditMode: 'OFFSET_WEEKLY_OT',
        creditAgainstDailyOvertime: true,
      },
    });
    const dailyStmt = engine.calculate(timecard, dailyCreditPolicy);
    expect(dailyStmt.totalsByCategory['HOLIDAY_CREDIT_OFFSET']?.amountMinor).toBe(-2000);
    expect(dailyStmt.grossPay.minorUnits).toBe(44000); // $460 - $20 = $440.00 (>= 18*$20 = $360)

    // Enabled creditAgainstSeventhDayOvertime on 7-day CA week:
    // Mon (holiday) 8h @ 1.5x ($80 extra), Tue-Sat 6h/day (30h), Sun (7th day) 4h @ 1.5x ($40 extra)
    const sevenDayTc = Timecard.create({
      id: 'tc-hol-ca-7th',
      employeeId: 'emp-hol-7',
      hourlyRate: Money.fromMinorUnits(2000, 'USD'),
      intervals: [
        makeUtcShift('d1', '2026-07-06T15:00:00Z', '2026-07-06T23:00:00Z', 'WORKED', 'America/Los_Angeles'),
        makeUtcShift('d2', '2026-07-07T15:00:00Z', '2026-07-07T21:00:00Z', 'WORKED', 'America/Los_Angeles'),
        makeUtcShift('d3', '2026-07-08T15:00:00Z', '2026-07-08T21:00:00Z', 'WORKED', 'America/Los_Angeles'),
        makeUtcShift('d4', '2026-07-09T15:00:00Z', '2026-07-09T21:00:00Z', 'WORKED', 'America/Los_Angeles'),
        makeUtcShift('d5', '2026-07-10T15:00:00Z', '2026-07-10T21:00:00Z', 'WORKED', 'America/Los_Angeles'),
        makeUtcShift('d6', '2026-07-11T15:00:00Z', '2026-07-11T21:00:00Z', 'WORKED', 'America/Los_Angeles'),
        makeUtcShift('d7', '2026-07-12T15:00:00Z', '2026-07-12T19:00:00Z', 'WORKED', 'America/Los_Angeles'),
      ],
    });
    const seventhCreditPolicy = createPolicyConfig({
      jurisdiction: CA_OVERTIME_ONLY,
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/Los_Angeles' },
      holiday: {
        holidayDates: ['2026-07-06'],
        workedHolidayMultiplier: '1.5',
        creditMode: 'OFFSET_WEEKLY_OT',
        creditAgainstSeventhDayOvertime: true,
      },
    });
    const seventhStmt = engine.calculate(sevenDayTc, seventhCreditPolicy);
    expect(seventhStmt.totalsByCategory['OVERTIME_7TH_DAY']?.minutes).toBe(240);
    expect(seventhStmt.totalsByCategory['HOLIDAY_CREDIT_OFFSET']?.amountMinor).toBe(-4000);
    // 8*$30 ($240) + 30*$20 ($600) + 4*$30 ($120) - $40 credit = $920.00
    expect(seventhStmt.grossPay.minorUnits).toBe(92000);
  });

  it('uses workweek weighted-average regular rate for holiday credit offset in multi-rate weeks', () => {
    const policy = createPolicyConfig({
      jurisdiction: US_FLSA_JURISDICTION,
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/New_York' },
      holiday: {
        holidayDates: ['2026-07-06'],
        workedHolidayMultiplier: '2.0',
        creditMode: 'OFFSET_WEEKLY_OT',
      },
    });

    // Mon (holiday): 10h @ $20/hr (2.0x -> extra holiday premium = 10 * $20 = $200)
    // Tue-Wed: 20h @ $20/hr
    // Thu-Fri: 20h @ $30/hr (total 50h: 30h @ $20 + 20h @ $30 -> weighted regular rate = $24.00/hr)
    // Weekly OT = 10h -> OT extra premium at weighted regular rate = 10 * $24.00 * 0.5 = $120.00 (12000 minor)
    // Credit offset = -min($200, $120) = -$120.00 (-12000 minor)
    const tc = Timecard.create({
      id: 'tc-hol-multirate',
      employeeId: 'emp-hol-8',
      hourlyRate: Money.fromMinorUnits(2000, 'USD'),
      intervals: [
        makeUtcShift('mon', '2026-07-06T12:00:00Z', '2026-07-06T22:00:00Z', 'WORKED', 'America/New_York', 2000),
        makeUtcShift('tue', '2026-07-07T12:00:00Z', '2026-07-07T22:00:00Z', 'WORKED', 'America/New_York', 2000),
        makeUtcShift('wed', '2026-07-08T12:00:00Z', '2026-07-08T22:00:00Z', 'WORKED', 'America/New_York', 2000),
        makeUtcShift('thu', '2026-07-09T12:00:00Z', '2026-07-09T22:00:00Z', 'WORKED', 'America/New_York', 3000),
        makeUtcShift('fri', '2026-07-10T12:00:00Z', '2026-07-10T22:00:00Z', 'WORKED', 'America/New_York', 3000),
      ],
    });

    const stmt = engine.calculate(tc, policy);
    expect(stmt.totalsByCategory['HOLIDAY_CREDIT_OFFSET']?.amountMinor).toBe(-12000);
    // Straight-time $1200 + holiday extra $200 + weekly OT extra $120 - credit $120 = $1400.00
    expect(stmt.grossPay.minorUnits).toBe(140000);
  });
});
