import { describe, expect, it } from 'vitest';
import {
  CalculatePayrunUseCase,
  type CalculatePayrunInput,
  type PayrunTimeEntryInput,
} from '../../src/application/CalculatePayrunUseCase.js';
import { DomainValidationError } from '../../src/domain/index.js';

const uc = new CalculatePayrunUseCase();

function shift(date: string, startHourUtc: number, hours: number, id: string): PayrunTimeEntryInput {
  const start = new Date(`${date}T00:00:00Z`);
  start.setUTCHours(startHourUtc);
  const end = new Date(start.getTime() + hours * 3_600_000);
  return { id, startUtc: start.toISOString(), endUtc: end.toISOString(), kind: 'WORKED' };
}

const WEEK = ['2026-07-06', '2026-07-07', '2026-07-08', '2026-07-09', '2026-07-10', '2026-07-11'];
const sixEightHourDays = WEEK.map((d, i) => shift(d, 8, 8, `d${i}`)); // 48h, Mon-Sat

const base: Omit<CalculatePayrunInput, 'jurisdictionCode' | 'entries'> = {
  employeeId: 'emp-1',
  payPeriod: { startDate: '2026-07-06', endDate: '2026-07-12' },
  timezone: 'UTC',
  baseRateMinor: 2000,
};

describe('Bug 1: NV rolling 24h shift crossing a workweek boundary', () => {
  it('counts each hour in the workweek in which it was worked', () => {
    const prevWeek = ['2026-06-29', '2026-06-30', '2026-07-01', '2026-07-02', '2026-07-03'].map(
      (d, i) => shift(d, 8, 8, `w${i}`),
    );
    const out = uc.execute({
      ...base,
      payPeriod: { startDate: '2026-06-29', endDate: '2026-07-12' },
      baseRateMinor: 2500, // >= $18 NV threshold: weekly OT only
      jurisdictionCode: 'US-NV',
      // Sun 20:00 -> Mon 04:00 straddles the Monday 00:00 workweek start
      entries: [...prevWeek, shift('2026-07-05', 20, 8, 'cross')],
    });

    const ot = out.lines.filter((l) => l.category === 'OVERTIME_WEEKLY');
    expect(ot.reduce((s, l) => s + l.minutes, 0)).toBe(240);
    expect(ot.every((l) => l.workweekKey === '2026-06-29')).toBe(true);
    // 44h straight time at $25 + 4h OT at $37.50
    expect(out.grossPay.minorUnits).toBe(125000);
  });
});

describe('Bug 2: worked-holiday premium below 1.5x belongs in the regular rate', () => {
  it('raises the overtime premium by the non-creditable holiday premium', () => {
    const out = uc.execute({
      ...base,
      jurisdictionCode: 'US-FLSA',
      holiday: { holidayDates: ['2026-07-06'], workedHolidayMultiplier: '1.25', creditMode: 'STACK' },
      entries: sixEightHourDays,
    });
    // Regular rate = (48h x $20 + 8h x $5) / 48h = $20.8333
    // Pay = 32h x $20 + 8h x $25 + 8h x $20 + 8h x 0.5 x $20.8333 = $1,083.33
    expect(out.grossPay.minorUnits).toBe(108333);
    const rr = out.auditTrail.find((a) => a.ruleId === 'WEIGHTED_AVERAGE_REGULAR_RATE');
    expect(rr?.explanation).toContain('non-creditable worked-holiday premium');
  });

  it('leaves a creditable (>= 1.5x) holiday premium out of the regular rate', () => {
    const out = uc.execute({
      ...base,
      jurisdictionCode: 'US-FLSA',
      holiday: { holidayDates: ['2026-07-06'], workedHolidayMultiplier: '1.5', creditMode: 'STACK' },
      entries: sixEightHourDays,
    });
    expect(out.auditTrail.some((a) => a.ruleId === 'WEIGHTED_AVERAGE_REGULAR_RATE')).toBe(false);
    // 32h x $20 + 8h x $30 + 8h x $30
    expect(out.grossPay.minorUnits).toBe(112000);
  });
});

describe('Bug 3: holiday premium is kept on hours that are also overtime', () => {
  const run = (holidayDate: string, creditMode: 'STACK' | 'OFFSET_WEEKLY_OT', extra: PayrunTimeEntryInput[] = []) =>
    uc.execute({
      ...base,
      jurisdictionCode: 'US-FLSA',
      holiday: { holidayDates: [holidayDate], workedHolidayMultiplier: '2.0', creditMode },
      entries: [...sixEightHourDays, ...extra],
    }).grossPay.minorUnits;

  it('STACK: holiday after hour 40 pays both premiums, same as a Monday holiday', () => {
    // Monday: 32h x $20 + 8h x $40 + 8h OT x $30 = $1,200
    expect(run('2026-07-06', 'STACK')).toBe(120000);
    // Saturday (hours 41-48): 40h x $20 + 8h x (2.0 + 0.5) x $20 = $1,200
    expect(run('2026-07-11', 'STACK')).toBe(120000);
  });

  it('OFFSET_WEEKLY_OT: creditable premium covers its own OT, same as a Monday holiday', () => {
    expect(run('2026-07-06', 'OFFSET_WEEKLY_OT')).toBe(112000);
    expect(run('2026-07-11', 'OFFSET_WEEKLY_OT')).toBe(112000);
  });

  it('OFFSET_WEEKLY_OT: leftover premium still credits other OT without double counting', () => {
    const sunday = [shift('2026-07-12', 8, 4, 'sun')]; // 52h week
    // Both orderings: required FLSA pay is $1,160; credited result is $1,200
    expect(run('2026-07-06', 'OFFSET_WEEKLY_OT', sunday)).toBe(120000);
    expect(run('2026-07-11', 'OFFSET_WEEKLY_OT', sunday)).toBe(120000);
  });
});

describe('Bug 4: pay-period bounds and prior-period workweek carry-in', () => {
  it('rejects entries that start outside the pay period', () => {
    expect(() =>
      uc.execute({ ...base, jurisdictionCode: 'US-FLSA', entries: [shift('2025-01-01', 8, 8, 'old')] }),
    ).toThrow(DomainValidationError);
  });

  it('counts prior-period hours in a shared workweek toward OT without paying them again', () => {
    const out = uc.execute({
      ...base,
      payPeriod: { startDate: '2026-07-09', endDate: '2026-07-15' }, // starts Thursday
      jurisdictionCode: 'US-FLSA',
      priorPeriodEntries: WEEK.slice(0, 3).map((d, i) => shift(d, 8, 8, `prior${i}`)), // Mon-Wed 24h
      entries: WEEK.slice(3).map((d, i) => shift(d, 8, 8, `cur${i}`)), // Thu-Sat 24h -> 48h week
    });
    expect(out.totalWorkedMinutes).toBe(1440);
    expect(out.totalsByCategory['REGULAR']?.minutes).toBe(960);
    expect(out.totalsByCategory['OVERTIME_WEEKLY']?.minutes).toBe(480);
    expect(out.lines.every((l) => l.localDate >= '2026-07-09')).toBe(true);
    // 16h x $20 + 8h x $30
    expect(out.grossPay.minorUnits).toBe(56000);
  });

  it('rejects carry-in entries outside the 7 days before the period', () => {
    expect(() =>
      uc.execute({
        ...base,
        payPeriod: { startDate: '2026-07-09', endDate: '2026-07-15' },
        jurisdictionCode: 'US-FLSA',
        priorPeriodEntries: [shift('2026-06-30', 8, 8, 'too-old')],
        entries: [],
      }),
    ).toThrow(DomainValidationError);
  });
});
