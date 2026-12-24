import { describe, expect, it } from 'vitest';
import {
  CalculatePayrunUseCase,
  type CalculatePayrunInput,
  type PayrunCalculationOutput,
} from '../../src/application/CalculatePayrunUseCase.js';

const uc = new CalculatePayrunUseCase();

/** A July 2026 (PDT) entry; hours are local and may run past 24. */
const work = (day: number, from: number, to: number, extra: object = {}) => ({
  id: `d${day}-${from}`,
  startUtc: new Date(Date.UTC(2026, 6, day, 7) + from * 3_600_000).toISOString(),
  endUtc: new Date(Date.UTC(2026, 6, day, 7) + to * 3_600_000).toISOString(),
  kind: 'WORKED' as const,
  ...extra,
});

const run = (over: Partial<CalculatePayrunInput>): PayrunCalculationOutput =>
  uc.execute({
    employeeId: 'emp-ca',
    payPeriod: { startDate: '2026-07-06', endDate: '2026-07-12' },
    timezone: 'America/Los_Angeles',
    baseRateMinor: 2000,
    jurisdictionCode: 'US-CA',
    entries: [],
    ...over,
  });

const amounts = (out: PayrunCalculationOutput, category: string) =>
  out.lines.filter((l) => l.category === category).map((l) => [l.localDate, l.amount.minorUnits]);
const meal = (out: PayrunCalculationOutput) => amounts(out, 'MEAL_PERIOD_PREMIUM');
const rest = (out: PayrunCalculationOutput) => amounts(out, 'REST_PERIOD_PREMIUM');
const split = (out: PayrunCalculationOutput) => amounts(out, 'SPLIT_SHIFT_PREMIUM');
const reporting = (out: PayrunCalculationOutput) => amounts(out, 'REPORTING_TIME_PAY');
const OWED = [['2026-07-06', 2000]];

describe('California meal period premium', () => {
  it.each([
    ['5h without a meal', [work(6, 8, 13)], []],
    ['just over 5h without a meal', [work(6, 8, 13.1)], OWED],
    ['8h without a meal', [work(6, 8, 16)], OWED],
    ['a 30-minute meal at the end of the 5th hour', [work(6, 8, 13), work(6, 13.5, 16.5)], []],
    ['a meal that starts after the 5th hour', [work(6, 8, 13.1), work(6, 13.6, 16.6)], OWED],
    ['a 27-minute meal, not rounded up', [work(6, 8, 12), work(6, 12.45, 16.45)], OWED],
    ['10h with one meal', [work(6, 8, 12), work(6, 12.5, 18.5)], []],
    ['over 10h with one meal', [work(6, 8, 12), work(6, 12.5, 18.6)], OWED],
    ['11h with two timely meals', [work(6, 8, 12), work(6, 12.5, 17.5), work(6, 18, 20)], []],
    ['a second meal that starts after the 10th hour', [work(6, 8, 12), work(6, 12.5, 18.6), work(6, 19.1, 20.1)], OWED],
    ['two missed meals: one premium a day', [work(6, 8, 20)], OWED],
  ])('%s', (_name, entries, expected) => {
    expect(meal(run({ entries }))).toEqual(expected);
  });

  it('counts a shift across midnight as one work period, on the day it began', () => {
    expect(meal(run({ entries: [work(6, 20, 28)] }))).toEqual(OWED);
    expect(meal(run({ entries: [work(6, 20, 24), work(6, 24.5, 28.5)] }))).toEqual([]);
    // 10.5h around a meal taken after midnight: the second meal is missing.
    expect(meal(run({ entries: [work(6, 19.5, 24), work(6, 24.5, 30.5)] }))).toEqual(OWED);
  });

  it('honors waivers only within their hour limits', () => {
    const waive = (which: 'FIRST' | 'SECOND') => ({ workdays: [{ date: '2026-07-06', waivedMealPeriods: [which] }] });
    expect(meal(run({ entries: [work(6, 8, 14)], ...waive('FIRST') }))).toEqual([]);
    expect(meal(run({ entries: [work(6, 8, 14.1)], ...waive('FIRST') }))).toEqual(OWED);
    const oneMeal = (end: number) => [work(6, 8, 12), work(6, 12.5, end)];
    expect(meal(run({ entries: oneMeal(20.5), ...waive('SECOND') }))).toEqual([]);
    expect(meal(run({ entries: oneMeal(20.6), ...waive('SECOND') }))).toEqual(OWED);
  });

  it('lets the caller state what the time entries cannot show', () => {
    const say = (mealPeriod: 'PROVIDED' | 'NOT_PROVIDED') => ({ workdays: [{ date: '2026-07-06', mealPeriod }] });
    expect(meal(run({ entries: [work(6, 8, 16)], ...say('PROVIDED') }))).toEqual([]);
    const punched = [work(6, 8, 12), work(6, 12.5, 16.5)];
    expect(meal(run({ entries: punched, ...say('NOT_PROVIDED') }))).toEqual(OWED);
    // No meal period is required in a 4h day.
    expect(meal(run({ entries: [work(6, 8, 12)], ...say('NOT_PROVIDED') }))).toEqual([]);
  });

  it('is not hours worked and does not change overtime', () => {
    const out = run({ entries: [work(6, 8, 18)] });
    expect(out.totalWorkedMinutes).toBe(600);
    expect(out.grossPay.minorUnits).toBe(8 * 2000 + 2 * 3000 + 2000);
    expect(out.workweekHours[0]).toMatchObject({ workedMinutes: 600, totalEarningsMinor: 22000 });
  });

  it('pays at the weighted regular rate, not the base rate', () => {
    // (8h x $20 + 8h x $30) / 16h = $25
    const out = run({ entries: [work(6, 8, 16), work(7, 8, 12, { rateMinor: 3000 }), work(7, 12.5, 16.5, { rateMinor: 3000 })] });
    expect(meal(out)).toEqual([['2026-07-06', 2500]]);
  });

  it('can be turned off alone, and applies to California only', () => {
    const entries = [work(6, 8, 16)];
    const workdays = [{ date: '2026-07-06', missedRestPeriod: true }];
    const off = run({ entries, workdays, policyOverrides: { overrideId: 'no-meal', shiftPremiums: { mealPeriod: null } } });
    expect([meal(off), rest(off)]).toEqual([[], OWED]);
    expect(run({ entries, jurisdictionCode: 'US-FLSA' }).grossPay.minorUnits).toBe(16000);
    expect(() => run({ entries, workdays, jurisdictionCode: 'US-FLSA' })).toThrow(/workdays/);
  });
});

describe('California rest period premium', () => {
  it('pays one hour a day when reported, on top of a meal premium', () => {
    const out = run({ entries: [work(6, 8, 16)], workdays: [{ date: '2026-07-06', missedRestPeriod: true }] });
    expect([meal(out), rest(out)]).toEqual([OWED, OWED]);
  });

  it('owes nothing in a day under 3.5 hours, where no rest period is due', () => {
    const workdays = [{ date: '2026-07-06', missedRestPeriod: true }];
    expect(rest(run({ entries: [work(6, 8, 11.4)], workdays }))).toEqual([]);
    expect(rest(run({ entries: [work(6, 8, 11.5)], workdays }))).toEqual(OWED);
  });
});

describe('California split shift premium', () => {
  const shift = (gap: number) => [work(6, 8, 11), work(6, 11 + gap, 14 + gap)];

  it('owes minimum wage for the hours plus one hour, less wages paid', () => {
    // 7h x $16.90 = $118.30
    expect(split(run({ baseRateMinor: 1690, entries: shift(3) }))).toEqual([['2026-07-06', 1690]]);
    // 6h x $17.50 = $105.00 paid
    expect(split(run({ baseRateMinor: 1750, entries: shift(3) }))).toEqual([['2026-07-06', 1330]]);
    expect(split(run({ baseRateMinor: 2000, entries: shift(3) }))).toEqual([]);
  });

  it('starts only beyond a one-hour meal, and can be marked as the employee\'s choice', () => {
    expect(split(run({ baseRateMinor: 1690, entries: shift(1) }))).toEqual([]);
    expect(split(run({ baseRateMinor: 1690, entries: shift(1.1) }))).toEqual([['2026-07-06', 1690]]);
    const workdays = [{ date: '2026-07-06', splitShiftExempt: true }];
    expect(split(run({ baseRateMinor: 1690, entries: shift(3), workdays }))).toEqual([]);
  });

  it('does not treat consecutive overnight shifts as split', () => {
    const entries = [work(6, 20, 24), work(6, 24.5, 28.5), work(7, 20, 24), work(7, 24.5, 28.5)];
    expect(split(run({ baseRateMinor: 1690, entries }))).toEqual([]);
  });

  it('does not count a gap covered by paid time off', () => {
    const entries = [...shift(3), { ...work(6, 11, 14), kind: 'PTO' as const }];
    expect(split(run({ baseRateMinor: 1690, entries }))).toEqual([]);
  });

  it('uses the local minimum wage supplied as an override', () => {
    const policyOverrides = {
      overrideId: 'city',
      minimumWage: { ruleId: 'CITY', schedule: [{ effectiveDate: '2026-01-01', hourlyMinor: 1900 }] },
    };
    // 7h x $19 - 6h x $20 = $13
    expect(split(run({ entries: shift(3), policyOverrides }))).toEqual([['2026-07-06', 1300]]);
  });

  it('says so when the minimum wage check is disabled and the premium cannot be figured', () => {
    const out = run({ entries: shift(3), policyOverrides: { overrideId: 'tipped', minimumWage: null } });
    expect(split(out)).toEqual([]);
    expect(out.auditTrail.some((e) => e.ruleId === 'CA_SPLIT_SHIFT_PREMIUM' && /minimum wage/.test(e.explanation))).toBe(true);
  });
});

describe('California reporting time pay', () => {
  const day = (scheduledHours: number, over: object = {}) => ({
    workdays: [{ date: '2026-07-06', scheduledMinutes: scheduledHours * 60, ...over }],
  });

  it.each([
    // [scheduled, worked, hours owed]
    [8, 1, 3],
    [8, 3.9, 0.1],
    [8, 4, 0],
    [6, 1, 2],
    [3, 1, 1], // half is 1.5h, raised to the 2h minimum
    [3, 1.5, 0], // half the schedule was worked
    [12, 3, 1], // half is 6h, capped at 4h
    [12, 5, 0],
  ])('scheduled %dh, worked %dh: owes %dh', (scheduled, worked, owed) => {
    const out = run({ entries: [work(6, 8, 8 + worked)], ...day(scheduled) });
    expect(reporting(out)).toEqual(owed === 0 ? [] : [['2026-07-06', owed * 2000]]);
    expect(out.totalWorkedMinutes).toBe(worked * 60);
  });

  it('pays an employee who reported and was given no work', () => {
    const out = run(day(8));
    expect(reporting(out)).toEqual([['2026-07-06', 8000]]);
    expect(out.totalWorkedMinutes).toBe(0);
    expect(out.lines[0]!.workweekKey).toBe('2026-07-06');
  });

  it('owes nothing when exempt (utility failure, act of God, employee left)', () => {
    expect(reporting(run({ entries: [work(6, 8, 9)], ...day(8, { reportingTimeExempt: true }) }))).toEqual([]);
  });

  it('matches the Labor Commissioner example of a call-back for a full shift', () => {
    // 1h, sent home, called back for 8h: 8h regular + 1h overtime + 3h reporting time.
    const out = run({
      entries: [work(6, 8, 9), work(6, 12, 16), work(6, 16.5, 20.5)],
      ...day(8, { secondReportEntryIds: ['d6-12', 'd6-16.5'] }),
    });
    expect(reporting(out)).toEqual([['2026-07-06', 6000]]);
    expect(out.grossPay.minorUnits).toBe(8 * 2000 + 3000 + 6000);
  });

  it('matches the Labor Commissioner example of a one-hour training after a shift ($157.50)', () => {
    const out = run({
      baseRateMinor: 1500,
      policyOverrides: { overrideId: 'dlse-example', minimumWage: null },
      entries: [work(6, 7, 11), work(6, 11.5, 15.5), work(6, 17.5, 18.5)],
      ...day(8, { secondReportEntryIds: ['d6-17.5'] }),
    });
    expect(reporting(out)).toEqual([['2026-07-06', 1500]]);
    expect(out.grossPay.minorUnits).toBe(15750);
  });

  it('pays two hours for a second report with no work, and does not call it a split shift', () => {
    const none = run({ entries: [work(6, 8, 12)], workdays: [{ date: '2026-07-06', secondReportEntryIds: [] }] });
    expect(reporting(none)).toEqual([['2026-07-06', 4000]]);
    const some = run({
      baseRateMinor: 1690,
      entries: [work(6, 8, 12), work(6, 15, 16)],
      workdays: [{ date: '2026-07-06', secondReportEntryIds: ['d6-15'] }],
    });
    expect([reporting(some), split(some)]).toEqual([[['2026-07-06', 1690]], []]);
  });
});

describe('Workday input checks and carry-in', () => {
  it.each([
    [[{ date: '2026-07-13' }], /outside/],
    [[{ date: '2026-07-06' }, { date: '2026-07-06' }], /twice/],
    [[{ date: '2026-07-06', scheduledMinutes: 0 }], /scheduledMinutes/],
    [[{ date: '2026-07-06', secondReportEntryIds: ['nope'] }], /nope/],
    [[{ date: '2026-07-07', secondReportEntryIds: ['d6-8'] }], /d6-8/],
  ])('rejects %j', (workdays, message) => {
    expect(() => run({ entries: [work(6, 8, 12)], workdays })).toThrow(message);
  });

  const midweek = { payPeriod: { startDate: '2026-07-08', endDate: '2026-07-14' } };

  it('does not pay prior-period premiums again, but records them for a later bonus', () => {
    const out = run({
      ...midweek,
      entries: [work(8, 8, 16)],
      priorPeriodEntries: [work(6, 8, 16)],
      workdays: [{ date: '2026-07-06', missedRestPeriod: true }],
    });
    expect([meal(out), rest(out)]).toEqual([[['2026-07-08', 2000]], []]);
    expect(out.workweekHours[0]).toMatchObject({ premiumPayMinutes: 180, premiumPayMinor: 6000 });
  });

  it('pays a missed meal that only shows once the shift runs into this period', () => {
    const out = run({ ...midweek, entries: [work(7, 24, 28)], priorPeriodEntries: [work(7, 20, 24)] });
    expect(meal(out)).toEqual([['2026-07-07', 2000]]);
  });
});

describe('Bonuses raise the rate of meal, rest and reporting-time pay', () => {
  const bonus = (over: object) => ({
    id: 'b',
    amountMinor: 8000,
    bonusType: 'PRODUCTION' as const,
    paidOn: '2026-07-10',
    earnedWorkweekKeys: ['2026-07-06'],
    ...over,
  });
  const trueUp = (out: PayrunCalculationOutput) =>
    out.lines.filter((l) => l.category === 'BONUS_PREMIUM_TRUE_UP').map((l) => [l.workweekKey, l.amount.minorUnits]);

  it('trues up this week', () => {
    // $80 / 8h = $10/hr on one premium hour
    const out = run({ entries: [work(6, 8, 16)], bonuses: [bonus({})] });
    expect(trueUp(out)).toEqual([['2026-07-06', 1000]]);
    expect(out.workweekHours[0]).toMatchObject({ premiumPayMinor: 3000, totalEarningsMinor: 16000 });
  });

  it('divides a flat-sum bonus by non-overtime hours, as for overtime', () => {
    // 10h day: $80 / 8 non-overtime hours = $10
    expect(trueUp(run({ entries: [work(6, 8, 18)], bonuses: [bonus({ bonusType: 'FLAT_SUM' })] }))).toEqual([['2026-07-06', 1000]]);
    // Production: $80 / 10h = $8
    expect(trueUp(run({ entries: [work(6, 8, 18)], bonuses: [bonus({})] }))).toEqual([['2026-07-06', 800]]);
  });

  it('trues up a prior week from its stored record and returns the revised record', () => {
    const prior = {
      workweekKey: '2026-06-29',
      workedMinutes: 480,
      overtime: [],
      totalEarningsMinor: 16000,
      premiumPayMinutes: 120,
      premiumPayMinor: 4000,
    };
    const out = run({ bonuses: [bonus({ earnedWorkweekKeys: ['2026-06-29'] })], priorWorkweeks: [prior] });
    expect(trueUp(out)).toEqual([['2026-06-29', 2000]]);
    expect(out.revisedPriorWorkweeks).toEqual([{ ...prior, premiumPayMinor: 6000 }]);
  });

  it('applies a percentage bonus to the premium pay', () => {
    const out = run({
      entries: [work(6, 8, 16)],
      bonuses: [bonus({ amountMinor: undefined, bonusType: 'PERCENT_OF_TOTAL_EARNINGS', percentOfEarnings: '10' })],
    });
    expect(amounts(out, 'NONDISCRETIONARY_BONUS')).toEqual([['2026-07-10', 1600]]);
    expect(trueUp(out)).toEqual([['2026-07-06', 200]]);
  });
});
