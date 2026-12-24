import { describe, expect, it } from 'vitest';
import {
  createPolicyRuleSet,
  Money,
  PayrollEngine,
  Timecard,
  US_CA_JURISDICTION,
  US_CO_JURISDICTION,
  US_FLSA_JURISDICTION,
  WorkInterval,
  type AdditionalEarning,
  type HolidayPolicyConfig,
  type JurisdictionPolicy,
  type NondiscretionaryBonus,
  type PayStatement,
  type WorkdayFacts,
  type WorkIntervalProps,
  type WorkweekHours,
} from '../../src/domain/index.js';

const TZ = 'America/Los_Angeles';
const WEEK = '2026-07-06';
const DAYS = ['06', '07', '08', '09', '10'];
const usd = (minor: number) => Money.fromMinorUnits(minor, 'USD');

/** Shift starting 08:00 local (PDT) in July 2026. */
function shift(day: string, hours: number, extra: Partial<WorkIntervalProps> = {}, startHour = 15): WorkInterval {
  const start = Date.UTC(2026, 6, Number(day), startHour);
  return WorkInterval.create({
    id: `d${day}`,
    startUtc: new Date(start).toISOString(),
    endUtc: new Date(start + hours * 3_600_000).toISOString(),
    timezone: TZ,
    kind: 'WORKED',
    ...extra,
  });
}
const week = (hours: number, extra: Partial<WorkIntervalProps> = {}, days = DAYS) =>
  days.map((d) => shift(d, hours, extra));

/** California without break rules, so only overtime is in play. */
const CA: JurisdictionPolicy = { ...US_CA_JURISDICTION, shiftPremiums: undefined };

function run(p: {
  intervals: WorkInterval[];
  earnings?: AdditionalEarning[];
  jurisdiction?: JurisdictionPolicy;
  rate?: number;
  bonuses?: NondiscretionaryBonus[];
  priorWorkweeks?: WorkweekHours[];
  carryIn?: string[];
  holiday?: Partial<HolidayPolicyConfig>;
  workdays?: WorkdayFacts[];
}): PayStatement {
  return new PayrollEngine().calculate(
    Timecard.create({
      id: 'tc',
      employeeId: 'emp',
      hourlyRate: usd(p.rate ?? 2000),
      intervals: p.intervals,
      additionalEarnings: p.earnings,
      bonuses: p.bonuses,
      priorWorkweeks: p.priorWorkweeks,
      carryInIntervalIds: p.carryIn,
      workdays: p.workdays,
    }),
    createPolicyRuleSet({
      jurisdiction: p.jurisdiction ?? US_FLSA_JURISDICTION,
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: TZ },
      holiday: p.holiday,
    }),
  );
}
const total = (s: PayStatement, category: string) => s.totalsByCategory[category]?.amountMinor ?? 0;
const commission = (minor: number, extra: Partial<AdditionalEarning> = {}): AdditionalEarning => ({
  id: 'com',
  type: 'COMMISSION',
  amount: usd(minor),
  earnedOn: '2026-07-10',
  ...extra,
});

describe('Additional earnings in the regular rate', () => {
  it('raises overtime by half the hourly value of a weekly commission (778.118)', () => {
    // $100 / 50h = $2/hr; 10h overtime x 0.5 x $2 = $10
    const s = run({ intervals: week(10), earnings: [commission(10000)] });
    expect(total(s, 'COMMISSION')).toBe(10000);
    expect(total(s, 'EARNINGS_OVERTIME_TRUE_UP')).toBe(1000);
    expect(s.grossPay.minorUnits).toBe(110000 + 11000);
  });

  it('owes nothing extra without overtime', () => {
    const s = run({ intervals: week(8), earnings: [commission(10000)] });
    expect(s.grossPay.minorUnits).toBe(90000);
  });

  it('pays an hourly shift differential on the named entries and counts it (778.207)', () => {
    // 20h x $2 = $40; $40 / 50h x 0.5 x 10h = $4
    const s = run({
      intervals: week(10),
      earnings: [{ id: 'night', type: 'SHIFT_DIFFERENTIAL', hourly: usd(200), entryIds: ['d06', 'd07'] }],
    });
    expect(s.totalsByCategory['SHIFT_DIFFERENTIAL']).toEqual({ minutes: 1200, amountMinor: 4000 });
    expect(total(s, 'EARNINGS_OVERTIME_TRUE_UP')).toBe(400);
    expect(s.totalWorkedMinutes).toBe(3000);
  });

  it('matches the pieceworker example of 29 CFR 778.111(a)', () => {
    // $523 for 50h: $10.46 regular rate, 10h x $5.23 extra = $575.30
    const s = run({
      intervals: week(10, { paidByOutput: true }),
      earnings: [{ id: 'pieces', type: 'PIECE_RATE', amount: usd(52300), earnedOn: '2026-07-06' }],
    });
    expect(s.grossPay.minorUnits).toBe(57530);
  });

  it('blends piece-rate hours with hourly hours', () => {
    // 40h at $20 + 10h on pieces for $300: $1100 / 50h = $22; + 10h x $11 = $1210
    const s = run({
      intervals: [...week(10, {}, DAYS.slice(0, 4)), shift('10', 10, { paidByOutput: true })],
      earnings: [{ id: 'pieces', type: 'PIECE_RATE', amount: usd(30000), earnedOn: '2026-07-10' }],
    });
    expect(s.grossPay.minorUnits).toBe(121000);
  });

  it('counts a mandatory service charge but not tips', () => {
    const tip = (type: 'TIPS' | 'CASH_TIPS' | 'SERVICE_CHARGE') =>
      run({ intervals: week(10), earnings: [{ id: 't', type, amount: usd(10000), earnedOn: '2026-07-10' }] });
    expect(tip('SERVICE_CHARGE').grossPay.minorUnits).toBe(121000);
    expect(tip('TIPS').grossPay.minorUnits).toBe(120000);
    expect(tip('TIPS').workweekHours[0]!.totalEarningsMinor).toBe(110000);
    expect(tip('CASH_TIPS').grossPay.minorUnits).toBe(110000);
  });

  it('includes earnings in the base of a percentage bonus', () => {
    // 10% of ($1100 + $100 + $10)
    const s = run({
      intervals: week(10),
      earnings: [commission(10000)],
      bonuses: [{ id: 'p', bonusType: 'PERCENT_OF_TOTAL_EARNINGS', percentOfEarnings: '10', paidOn: '2026-07-10', earnedWorkweekKeys: [WEEK] }],
    });
    expect(total(s, 'NONDISCRETIONARY_BONUS')).toBe(12100);
  });

  it('pays an earning in a week with no hours, with no overtime', () => {
    const s = run({ intervals: [], earnings: [commission(10000)] });
    expect(s.grossPay.minorUnits).toBe(10000);
  });

  it('trues up prior weeks for a commission worked out later (778.119-.120)', () => {
    // $100 a week. Prior week: $100 / 45h x 0.5 x 5h = $5.56. This week (40h): nothing.
    const s = run({
      intervals: week(8),
      earnings: [
        { id: 'm', type: 'COMMISSION', amount: usd(20000), paidOn: '2026-07-10', earnedWorkweekKeys: ['2026-06-29', WEEK] },
      ],
      priorWorkweeks: [
        { workweekKey: '2026-06-29', workedMinutes: 2700, overtime: [{ multiplier: '1.5', minutes: 300 }], totalEarningsMinor: 95000 },
      ],
    });
    expect(total(s, 'COMMISSION')).toBe(20000);
    expect(total(s, 'EARNINGS_OVERTIME_TRUE_UP')).toBe(556);
    expect(s.revisedPriorWorkweeks[0]!.totalEarningsMinor).toBe(95000 + 10000 + 556);
  });

  it('is independent of the order earnings are given in', () => {
    const a = commission(10000);
    const b = commission(3333, { id: 'b', earnedOn: '2026-07-08' });
    const one = run({ intervals: week(10), earnings: [a, b] });
    const two = run({ intervals: week(10), earnings: [b, a] });
    expect(JSON.stringify(one)).toBe(JSON.stringify(two));
  });
});

describe('Additional earnings in California', () => {
  it('prices a flat per-shift differential by Alvarado and an hourly one by all hours', () => {
    // 40h straight + 10h daily OT. Flat $60 / 40h x 1.5 x 10h = $22.50; hourly $60 / 50h x 0.5 x 10h = $6
    const flat = run({
      jurisdiction: CA,
      intervals: week(10),
      earnings: [{ id: 'f', type: 'SHIFT_DIFFERENTIAL', amount: usd(6000), earnedOn: '2026-07-06' }],
    });
    expect(total(flat, 'EARNINGS_OVERTIME_TRUE_UP')).toBe(2250);
    const hourly = run({
      jurisdiction: CA,
      intervals: week(10),
      earnings: [{ id: 'h', type: 'SHIFT_DIFFERENTIAL', hourly: usd(600), entryIds: ['d06'] }],
    });
    expect(total(hourly, 'EARNINGS_OVERTIME_TRUE_UP')).toBe(600);
  });

  it('raises a missed-meal premium by the same regular rate', () => {
    // One 8h shift, no meal: $80 commission / 8h = $10/hr on the premium hour
    const s = run({
      jurisdiction: US_CA_JURISDICTION,
      intervals: [shift('06', 8)],
      earnings: [commission(8000)],
    });
    expect(total(s, 'MEAL_PERIOD_PREMIUM')).toBe(2000);
    expect(total(s, 'EARNINGS_PREMIUM_TRUE_UP')).toBe(1000);
    expect(s.workweekHours[0]!.premiumPayMinor).toBe(3000);
  });

  it('counts piece pay against a split shift premium and does not add minimum wage to reporting pay', () => {
    const s = run({
      jurisdiction: US_CA_JURISDICTION,
      intervals: [
        shift('06', 3, { id: 'am', paidByOutput: true }),
        shift('06', 3, { id: 'pm', paidByOutput: true }, 21),
        shift('07', 1, { paidByOutput: true }),
      ],
      earnings: [
        { id: 'p1', type: 'PIECE_RATE', amount: usd(18000), earnedOn: '2026-07-06' },
        { id: 'p2', type: 'PIECE_RATE', amount: usd(3000), earnedOn: '2026-07-07' },
      ],
      workdays: [{ date: '2026-07-07', scheduledMinutes: 480 }],
    });
    expect(total(s, 'SPLIT_SHIFT_PREMIUM')).toBe(0);
    // 3h owed at $210 / 7h = $30/hr
    expect(total(s, 'REPORTING_TIME_PAY') + total(s, 'EARNINGS_PREMIUM_TRUE_UP')).toBe(9000);
  });

  it('settles a workweek split over two pay periods to the same total', () => {
    const early = [commission(10000, { id: 'e', earnedOn: '2026-07-06' })];
    const late = [commission(10000, { id: 'l' })];
    const one = run({ jurisdiction: US_CA_JURISDICTION, intervals: week(10), earnings: [...early, ...late] });
    const p1 = run({ jurisdiction: US_CA_JURISDICTION, intervals: week(10, {}, ['06', '07']), earnings: early });
    const p2 = run({
      jurisdiction: US_CA_JURISDICTION,
      intervals: week(10),
      carryIn: ['d06', 'd07'],
      earnings: [{ ...early[0]!, isCarryIn: true }, ...late],
    });
    expect(total(p1, 'EARNINGS_OVERTIME_TRUE_UP')).toBe(1000); // $5/hr x 0.5 x 4h
    expect(total(p2, 'EARNINGS_OVERTIME_TRUE_UP')).toBe(1000); // $20 for the week, less $10 paid
    expect(total(p2, 'COMMISSION')).toBe(10000);
    expect(p1.grossPay.minorUnits + p2.grossPay.minorUnits).toBe(one.grossPay.minorUnits);
    expect(p2.workweekHours).toEqual(one.workweekHours);
  });

  it('does not claw back when later hours dilute an earlier true-up', () => {
    const early = commission(10000, { id: 'e', earnedOn: '2026-07-06', isCarryIn: true });
    const p2 = run({
      jurisdiction: CA,
      intervals: [shift('06', 12), ...week(8, {}, ['07', '08'])],
      carryIn: ['d06'],
      earnings: [early],
    });
    expect(total(p2, 'EARNINGS_OVERTIME_TRUE_UP')).toBe(0);
    expect(p2.grossPay.minorUnits).toBe(32000);
  });
});

describe('Holiday premium credit against the earnings true-up', () => {
  const holiday = { holidayDates: [WEEK], workedHolidayMultiplier: '2.0', creditMode: 'OFFSET_WEEKLY_OT' as const };

  it('credits unused premium, once', () => {
    // 44h, 4h OT ($40 premium) against $160 holiday premium: $120 unused. True-up $440/44h x 0.5 x 4h = $20.
    const intervals = [shift('06', 8), ...week(9, {}, DAYS.slice(1))];
    const plain = run({ intervals, holiday });
    const s = run({ intervals, holiday, earnings: [commission(44000)] });
    expect(total(s, 'EARNINGS_OVERTIME_TRUE_UP')).toBe(2000);
    expect(s.grossPay.minorUnits).toBe(plain.grossPay.minorUnits + 44000);
    expect(s.workweekHours[0]!.unusedHolidayCreditMinor).toBe(10000);
  });
});

describe('Tip credit', () => {
  const tips = (minor: number): AdditionalEarning => ({ id: 't', type: 'CASH_TIPS', amount: usd(minor), earnedOn: '2026-07-06' });

  it('figures overtime on the full minimum wage, less the credit', () => {
    // 40h x $2.13 + 10h x (1.5 x $7.25 - $5.12) = $142.75
    const s = run({ rate: 213, intervals: week(10, { tipCreditMinor: 512 }), earnings: [tips(30000)] });
    expect(s.grossPay.minorUnits).toBe(14275);
    // Colorado 2026: 40h x $12.14 + 10h x (1.5 x $15.16 - $3.02)
    const co = run({ jurisdiction: US_CO_JURISDICTION, rate: 1214, intervals: week(10, { tipCreditMinor: 302 }), earnings: [tips(30000)] });
    expect(co.grossPay.minorUnits).toBe(48560 + 19720);
  });

  it('is rejected when tips do not cover it, it is too large, or the state has none', () => {
    const intervals = week(8, { tipCreditMinor: 512 });
    expect(() => run({ rate: 213, intervals, earnings: [tips(20479)] })).toThrow(/tips/);
    expect(() => run({ rate: 213, intervals, earnings: [tips(20480)] })).not.toThrow();
    expect(() => run({ rate: 213, intervals: week(8, { tipCreditMinor: 513 }), earnings: [tips(90000)] })).toThrow(/more than/);
    expect(() => run({ rate: 212, intervals, earnings: [tips(90000)] })).toThrow(/minimum wage/);
    expect(() => run({ jurisdiction: CA, intervals, earnings: [tips(90000)] })).toThrow(/no tip credit/);
  });
});

describe('Safeguards', () => {
  it('rejects output pay below minimum wage, or missing', () => {
    const intervals = week(8, { paidByOutput: true }); // 40h x $7.25 = $290
    expect(() => run({ intervals, earnings: [commission(28999)] })).toThrow(/minimum wage/);
    expect(() => run({ intervals, earnings: [commission(29000)] })).not.toThrow();
    expect(() => run({ jurisdiction: { ...US_FLSA_JURISDICTION, minimumWage: undefined }, intervals })).toThrow(/paidByOutput/);
  });

  it('rejects a holiday premium on output hours, which have no hourly rate', () => {
    expect(() =>
      run({ intervals: week(8, { paidByOutput: true }), earnings: [commission(90000)], holiday: { holidayDates: [WEEK] } }),
    ).toThrow(/holiday/);
  });

  it.each<[string, Partial<AdditionalEarning>]>([
    ['no amount', { amount: undefined }],
    ['no date', { earnedOn: undefined }],
    ['hourly commission', { amount: undefined, earnedOn: undefined, hourly: usd(100), entryIds: ['d06'] }],
    ['unknown entry', { type: 'SHIFT_DIFFERENTIAL', amount: undefined, earnedOn: undefined, hourly: usd(100), entryIds: ['nope'] }],
    ['weeks without paidOn', { earnedOn: undefined, earnedWorkweekKeys: [WEEK] }],
    ['weeks without hours', { earnedOn: undefined, paidOn: '2026-07-10', earnedWorkweekKeys: ['2026-06-29'] }],
    ['other currency', { amount: Money.fromMinorUnits(100, 'EUR') }],
  ])('rejects %s', (_name, extra) => {
    expect(() => run({ intervals: week(8), earnings: [commission(100, extra)] })).toThrow(/com/);
  });
});
