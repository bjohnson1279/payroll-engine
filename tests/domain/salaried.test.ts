import { describe, expect, it } from 'vitest';
import {
  CalculatePayrunUseCase,
  MemoryPayrunHistory,
  PayrunService,
  type CalculatePayrunInput,
  type SalaryInput,
} from '../../src/index.js';
import { addDays, days, week } from '../payruns.js';

const MONDAY = '2026-07-06';
const useCase = new CalculatePayrunUseCase();

const weekly = (amountMinor: number, extra: Partial<SalaryInput> = {}): SalaryInput => ({
  amountMinor,
  payFrequency: 'WEEKLY',
  exemption: 'NONE',
  ...extra,
});
/** One FLSA week, Monday to Friday, paid by salary instead of by the hour. */
const salaried = (
  hoursPerDay: number,
  salary: SalaryInput,
  extra: Partial<CalculatePayrunInput> = {},
): CalculatePayrunInput => ({
  ...week(MONDAY, hoursPerDay, extra),
  baseRateMinor: undefined,
  salary,
});
const gross = (input: CalculatePayrunInput) => useCase.execute(input).grossPay.minorUnits;
const noBreakRules = { overrideId: 'no-breaks', shiftPremiums: null };

describe('Salaried employees who earn overtime', () => {
  it('get the salary plus 1.5x its hourly equivalent for hours over 40', () => {
    const out = useCase.execute(salaried(9, weekly(100_000)));
    expect(out.totalsByCategory).toEqual({
      SALARY: { minutes: 0, amountMinor: 100_000 },
      REGULAR: { minutes: 2400, amountMinor: 0 },
      OVERTIME_WEEKLY: { minutes: 300, amountMinor: 18_750 },
    });
    expect(out.grossPay.minorUnits).toBe(118_750);
    expect(out.totalWorkedMinutes).toBe(2700);
  });

  it('get the full salary in a short week', () => {
    expect(gross(salaried(7, weekly(100_000)))).toBe(100_000);
    expect(gross(salaried(8, weekly(100_000), { entries: [] }))).toBe(100_000);
  });

  it('get straight time between a shorter agreed week and 40 hours (29 CFR 778.113)', () => {
    // $700 for 35h is $20/hr: 5h at $20, then 5h at $30.
    expect(gross(salaried(9, weekly(70_000, { weeklyMinutes: 2100 })))).toBe(95_000);
  });

  it.each([
    ['BIWEEKLY', '2026-07-19', 230_769],
    ['SEMI_MONTHLY', '2026-07-20', 250_000],
    ['MONTHLY', '2026-08-05', 500_000],
  ] as const)('turn an annual salary into a %s one', (payFrequency, endDate, period) => {
    const out = useCase.execute(
      salaried(9, { annualMinor: 6_000_000, payFrequency, exemption: 'NONE' }, {
        payPeriod: { startDate: MONDAY, endDate },
      }),
    );
    expect(out.totalsByCategory['SALARY']!.amountMinor).toBe(period);
    // $60,000 / 2,080h = $28.846, rounded up to the cent; 5h x 1.5.
    expect(out.totalsByCategory['OVERTIME_WEEKLY']!.amountMinor).toBe(21_638);
  });

  it('get California daily overtime on 1/40 of the weekly salary', () => {
    const input = salaried(10, weekly(100_000), {
      jurisdictionCode: 'US-CA',
      policyOverrides: noBreakRules,
      entries: days(MONDAY, [0, 1, 2, 3], 10),
    });
    expect(gross(input)).toBe(100_000 + 8 * 3750);
  });

  it('are not paid again for PTO and unworked holidays', () => {
    const [mon, ...rest] = days(MONDAY, [0, 1, 2, 3, 4], 8);
    for (const kind of ['PTO', 'UNWORKED_HOLIDAY'] as const) {
      for (const unworkedHolidayIncludedInRegularRate of [false, true]) {
        const holiday = { holidayDates: [MONDAY], unworkedHolidayIncludedInRegularRate };
        expect(gross(salaried(8, weekly(100_000), { holiday, entries: [{ ...mon!, kind }, ...rest] }))).toBe(100_000);
      }
    }
  });

  it('get only the premium on top of the salary for a worked holiday', () => {
    expect(gross(salaried(8, weekly(100_000), { holiday: { holidayDates: [MONDAY] } }))).toBe(110_000);
    // 8h more than the salary covers: straight time on them, and the premium on the holiday.
    const six = days(MONDAY, [0, 1, 2, 3, 4, 5], 8);
    expect(gross(salaried(8, weekly(100_000), { holiday: { holidayDates: [MONDAY] }, entries: six }))).toBe(130_000);
  });

  it('can lose pay for unpaid time, and are then paid for any hours beyond the reduced week', () => {
    const friday = weekly(100_000, { unpaidAbsences: [{ date: '2026-07-10' }] });
    const out = useCase.execute(salaried(8, friday, { entries: days(MONDAY, [0, 1, 2, 3], 8) }));
    expect(out.grossPay.minorUnits).toBe(80_000);
    expect(out.totalsByCategory['SALARY_DEDUCTION']).toEqual({ minutes: 480, amountMinor: -20_000 });
    expect(gross(salaried(8, friday, { entries: days(MONDAY, [0, 1, 2, 3], 9) }))).toBe(90_000);
    const twoHours = weekly(100_000, { unpaidAbsences: [{ date: '2026-07-10', minutes: 120 }] });
    expect(gross(salaried(8, twoHours))).toBe(95_000 + 5000);
  });

  it('count the hours of a workweek shared with the prior pay period', () => {
    const input: CalculatePayrunInput = {
      ...salaried(10, { amountMinor: 250_000, payFrequency: 'SEMI_MONTHLY', exemption: 'NONE' }),
      payPeriod: { startDate: '2026-07-16', endDate: '2026-07-31' },
      priorPeriodEntries: days('2026-07-13', [0, 1, 2], 10),
      entries: days('2026-07-13', [3, 4], 10),
    };
    expect(gross(input)).toBe(250_000 + 43_275);
  });

  it('are paid for earlier hours of a shared workweek that unpaid time leaves uncovered', () => {
    // Mon-Wed: 36h, all covered when paid. Thu and Fri off unpaid leaves 24h covered: 12h are owed.
    const input: CalculatePayrunInput = {
      ...salaried(12, {
        amountMinor: 216_666,
        payFrequency: 'SEMI_MONTHLY',
        exemption: 'NONE',
        unpaidAbsences: [{ date: '2026-07-16' }, { date: '2026-07-17' }],
      }),
      payPeriod: { startDate: '2026-07-16', endDate: '2026-07-31' },
      priorPeriodEntries: days('2026-07-13', [0, 1, 2], 12),
      entries: [],
    };
    const out = useCase.execute(input);
    // $2,166.66 x 24 / 52 / 40 = $25.00 an hour; 12 workdays in the period.
    expect(out.lines.map((l) => [l.category, l.amount.minorUnits])).toEqual([
      ['SALARY', 216_666],
      ['SALARY_DEDUCTION', -18_056],
      ['SALARY_DEDUCTION', -18_055],
      ['SALARY', 30_000],
    ]);
  });

  it('are covered for a full week also when the workweek starts in the afternoon', () => {
    const input = salaried(8, weekly(100_000), { workweek: { startDayOfWeek: 7, startHourLocal: 15 } });
    expect(gross(input)).toBe(100_000);
  });

  it('have their bonuses and commissions raise overtime', () => {
    const out = useCase.execute(
      salaried(10, weekly(100_000), {
        bonuses: [{ id: 'b', amountMinor: 10_000, bonusType: 'PRODUCTION', paidOn: MONDAY, earnedWorkweekKeys: [MONDAY] }],
        additionalEarnings: [{ id: 'c', type: 'COMMISSION', amountMinor: 5000, earnedOn: MONDAY }],
      }),
    );
    // $100 and $50 over 50h, half of it for 10h.
    expect(out.totalsByCategory['BONUS_OVERTIME_TRUE_UP']!.amountMinor).toBe(1000);
    expect(out.totalsByCategory['EARNINGS_OVERTIME_TRUE_UP']!.amountMinor).toBe(500);
  });

  it('have a percentage bonus figured on the salary, not only on the hours worked', () => {
    const pct = { bonuses: [{ id: 'p', bonusType: 'PERCENT_OF_TOTAL_EARNINGS' as const, percentOfEarnings: '10', paidOn: MONDAY, earnedWorkweekKeys: [MONDAY] }] };
    const bonusOf = (hours: number) =>
      useCase.execute(salaried(hours, weekly(100_000), pct)).totalsByCategory['NONDISCRETIONARY_BONUS']!.amountMinor;
    expect(bonusOf(7)).toBe(10_000);
    expect(bonusOf(9)).toBe(11_875);
  });

  it('are held to minimum wage', () => {
    const ca = (amount: number) =>
      salaried(8, weekly(amount), { jurisdictionCode: 'US-CA', policyOverrides: noBreakRules });
    expect(gross(ca(67_600))).toBe(67_600);
    expect(() => gross(ca(67_580))).toThrow(/minimum wage/);
  });

  it('cannot have a salary that covers overtime hours', () => {
    expect(() => gross(salaried(9, weekly(100_000, { weeklyMinutes: 2700 })))).toThrow(/at most 40 hours/);
  });
});

describe('Exempt employees', () => {
  const exempt = (amountMinor: number, extra: Partial<SalaryInput> = {}) =>
    weekly(amountMinor, { exemption: 'EXECUTIVE', ...extra });

  it('get the salary whatever the hours, without overtime, premiums or breaks', () => {
    for (const code of ['US-FLSA', 'US-CA', 'US-NV', 'US-AK', 'PR']) {
      const input = salaried(13, exempt(200_000), {
        jurisdictionCode: code,
        entries: days(MONDAY, [0, 1, 2, 3, 4, 5, 6], 13),
        holiday: { holidayDates: [MONDAY] },
      });
      const out = useCase.execute(input);
      expect(out.totalsByCategory, code).toEqual({
        SALARY: { minutes: 0, amountMinor: 200_000 },
        REGULAR: { minutes: 7 * 780, amountMinor: 0 },
      });
      expect(out.workweekHours, code).toEqual([
        { workweekKey: MONDAY, workedMinutes: 7 * 780, overtime: [], totalEarningsMinor: 200_000 },
      ]);
    }
    expect(gross(salaried(0, exempt(200_000), { entries: [] }))).toBe(200_000);
  });

  const at = (code: string, monday: string, amount: number, extra: Partial<SalaryInput> = {}) =>
    gross({
      ...salaried(8, exempt(amount, extra), { jurisdictionCode: code }),
      payPeriod: { startDate: monday, endDate: addDays(monday, 6) },
      entries: [],
    });

  it.each([
    ['US-FLSA', '2026-07-06', 68_400],
    ['US-NV', '2026-07-06', 68_400],
    ['PR', '2026-07-06', 45_500],
    ['US-CA', '2026-07-06', 135_200],
    ['US-CA', '2027-01-04', 139_200],
    ['US-CO', '2026-07-06', 111_123],
    ['US-CO', '2027-01-04', 115_123],
    ['US-AK', '2026-06-01', 104_000],
    ['US-AK', '2026-07-06', 112_000],
    ['US-AK', '2027-07-05', 120_000],
  ])('need at least the salary for %s in the week of %s', (code, monday, minimum) => {
    expect(at(code, monday, minimum)).toBe(minimum);
    expect(() => at(code, monday, minimum - 1)).toThrow(/exempt salary minimum/);
  });

  it('accept the published equivalents for longer pay periods', () => {
    const run = (code: string, endDate: string, salary: SalaryInput) =>
      gross({ ...salaried(8, salary, { jurisdictionCode: code }), payPeriod: { startDate: '2027-02-01', endDate }, entries: [] });
    const terms = { exemption: 'ADMINISTRATIVE' } as const;
    expect(run('US-FLSA', '2027-02-14', { ...terms, amountMinor: 136_800, payFrequency: 'BIWEEKLY' })).toBe(136_800);
    expect(run('US-FLSA', '2027-02-15', { ...terms, amountMinor: 148_200, payFrequency: 'SEMI_MONTHLY' })).toBe(148_200);
    expect(run('US-FLSA', '2027-02-28', { ...terms, amountMinor: 296_400, payFrequency: 'MONTHLY' })).toBe(296_400);
    expect(run('PR', '2027-02-15', { ...terms, amountMinor: 98_583, payFrequency: 'SEMI_MONTHLY' })).toBe(98_583);
    expect(run('US-CO', '2027-02-15', { ...terms, annualMinor: 5_986_400, payFrequency: 'SEMI_MONTHLY' })).toBe(249_433);
    expect(run('US-CA', '2027-02-28', { exemption: 'COMPUTER', amountMinor: 1_059_237, payFrequency: 'MONTHLY' })).toBe(1_059_237);
  });

  it('are checked against each rate for its share of a pay period that a change falls in', () => {
    const run = (amountMinor: number) =>
      gross({
        ...salaried(8, { amountMinor, payFrequency: 'BIWEEKLY', exemption: 'PROFESSIONAL' }, { jurisdictionCode: 'US-CA' }),
        payPeriod: { startDate: '2026-12-28', endDate: '2027-01-10' },
        entries: [],
      });
    // Four workdays at $1,352 a week and six at $1,392 average $1,376.
    expect(run(275_200)).toBe(275_200);
    expect(() => run(275_100)).toThrow(/exempt salary minimum/);
  });

  it('need no minimum salary where the law sets none for the occupation', () => {
    expect(at('US-FLSA', MONDAY, 30_000, { exemption: 'TEACHER' })).toBe(30_000);
    expect(at('US-CO', MONDAY, 30_000, { exemption: 'DOCTOR_OR_LAWYER' })).toBe(30_000);
    expect(at('US-CA', MONDAY, 30_000, { exemption: 'OUTSIDE_SALES' })).toBe(30_000);
    expect(() => at('US-CA', MONDAY, 30_000, { exemption: 'DOCTOR_OR_LAWYER' })).toThrow(/exempt salary minimum/);
    // $1,352 is enough for other exemptions in California, but not for computer professionals.
    expect(() => at('US-CA', MONDAY, 135_200, { exemption: 'COMPUTER' })).toThrow(/2357\.18/);
  });

  it('must earn minimum wage for all hours in Colorado', () => {
    const run = (hours: number, localityCode?: string) =>
      gross({
        ...salaried(8, exempt(115_123), { jurisdictionCode: 'US-CO', localityCode }),
        payPeriod: { startDate: '2027-01-04', endDate: '2027-01-10' },
        entries: days('2027-01-04', [0, 1, 2, 3, 4, 5], hours),
      });
    expect(run(12)).toBe(115_123); // 72h x $15.71 = $1,131.12
    expect(() => run(12.5)).toThrow(/minimum wage for all 75h/);
    expect(() => run(12, 'US-CO-DENVER')).toThrow(/minimum wage for all 72h/);
  });

  it('can have the salary test replaced or turned off', () => {
    const run = (exemptSalary: { ruleId: string; schedule: { effectiveDate: string; weeklyMinor: number }[] } | null) =>
      gross(salaried(8, exempt(100_000), { jurisdictionCode: 'US-CA', policyOverrides: { overrideId: 'o', exemptSalary } }));
    expect(run(null)).toBe(100_000);
    expect(run({ ruleId: 'X', schedule: [{ effectiveDate: '2026-01-01', weeklyMinor: 90_000 }] })).toBe(100_000);
    expect(() => run({ ruleId: 'X', schedule: [{ effectiveDate: '2026-01-01', weeklyMinor: 110_000 }] })).toThrow(/\[X\]/);
  });

  it('are flagged when the salary minimum for a date is not known', () => {
    const out = useCase.execute({
      ...salaried(8, exempt(300_000), { jurisdictionCode: 'US-CA', entries: [] }),
      payPeriod: { startDate: '2028-01-03', endDate: '2028-01-09' },
    });
    expect(out.auditTrail.some((e) => e.ruleId === 'CA_EXEMPT_SALARY_UNCONFIRMED')).toBe(true);
  });

  describe('lose salary only for absences the law allows', () => {
    const off = (absence: object, code = 'US-FLSA', worked = [0, 1, 2, 3]) =>
      gross(
        salaried(8, exempt(200_000, { unpaidAbsences: [{ date: '2026-07-10', ...absence }] }), {
          jurisdictionCode: code,
          entries: days(MONDAY, worked, 8),
        }),
      );

    it('full days off for personal reasons, sickness or suspension', () => {
      for (const reason of ['PERSONAL', 'SICKNESS', 'DISCIPLINARY_SUSPENSION']) {
        expect(off({ reason }), reason).toBe(160_000);
        expect(() => off({ reason, minutes: 240 }), reason).toThrow(/full day/);
        expect(() => off({ reason }, 'US-FLSA', [0, 1, 2, 3, 4]), reason).toThrow(/worked/);
      }
    });

    it('part days only for family and medical leave', () => {
      expect(off({ reason: 'FAMILY_MEDICAL_LEAVE', minutes: 240 }, 'US-FLSA', [0, 1, 2, 3, 4])).toBe(180_000);
    });

    it('no disciplinary suspension in California', () => {
      expect(off({ reason: 'PERSONAL' }, 'US-CA')).toBe(160_000);
      expect(() => off({ reason: 'DISCIPLINARY_SUSPENSION' }, 'US-CA')).toThrow(/US-CA/);
    });

    it('no absence without a reason', () => {
      expect(() => off({})).toThrow(/reason/);
    });

    it('a whole workweek without work, but not part of one', () => {
      const noWork = (offsets: number[], worked: number[]) =>
        gross({
          ...salaried(8, {
            amountMinor: 400_000,
            payFrequency: 'BIWEEKLY',
            exemption: 'EXECUTIVE',
            unpaidAbsences: offsets.map((o) => ({ date: addDays(MONDAY, o), reason: 'NO_WORK_ALL_WEEK' as const })),
          }),
          payPeriod: { startDate: MONDAY, endDate: addDays(MONDAY, 13) },
          entries: days(MONDAY, worked, 8),
        });
      expect(noWork([0, 1, 2, 3, 4], [7])).toBe(200_000);
      expect(noWork([0, 1, 2, 3, 4, 7, 8, 9, 10, 11], [])).toBe(0);
      expect(() => noWork([0, 1], [])).toThrow(/whole workweek/);
      expect(() => noWork([0, 1, 2, 3, 4], [5])).toThrow(/whole workweek/);
    });

    it('nothing on a day that is not a scheduled workday, or twice for one day', () => {
      expect(() => off({ date: '2026-07-11', reason: 'PERSONAL' })).toThrow(/not a scheduled workday/);
      const twice = [1, 2].map(() => ({ date: '2026-07-10', reason: 'PERSONAL' as const }));
      expect(() => gross(salaried(8, exempt(200_000, { unpaidAbsences: twice }), { entries: [] }))).toThrow(/twice/);
    });
  });

  it('get bonuses and commissions without extra overtime', () => {
    const out = useCase.execute(
      salaried(12, exempt(100_000), {
        entries: [],
        bonuses: [{ id: 'b', amountMinor: 50_000, bonusType: 'FLAT_SUM', paidOn: MONDAY, earnedWorkweekKeys: [MONDAY] }],
        additionalEarnings: [{ id: 'c', type: 'COMMISSION', amountMinor: 7000, paidOn: MONDAY, earnedWorkweekKeys: [MONDAY] }],
      }),
    );
    expect(out.grossPay.minorUnits).toBe(157_000);
  });

  it('cannot give break and shift facts', () => {
    const workdays = [{ date: MONDAY, missedRestPeriod: true }];
    expect(() => gross(salaried(8, exempt(200_000), { jurisdictionCode: 'US-CA', workdays }))).toThrow(/exempt/);
  });

  it('build up history without time entries, so a later bonus finds its weeks', async () => {
    const payroll = new PayrunService({ history: new MemoryPayrunHistory() });
    const run = (monday: string, extra: Partial<CalculatePayrunInput> = {}) =>
      payroll.calculate('t', {
        ...salaried(8, exempt(100_000), { entries: [], ...extra }),
        payPeriod: { startDate: monday, endDate: addDays(monday, 6) },
      });
    await run('2026-07-06');
    const out = await run('2026-07-13', {
      bonuses: [
        { id: 'p', bonusType: 'PERCENT_OF_TOTAL_EARNINGS', percentOfEarnings: '10', paidOn: '2026-07-13', earnedWorkweekKeys: ['2026-07-06', '2026-07-13'] },
      ],
    });
    expect(out.grossPay.minorUnits).toBe(120_000);
  });
});

describe('A salary for part of a pay period', () => {
  const partial = (extra: Partial<SalaryInput>) =>
    gross({
      ...salaried(8, { amountMinor: 250_000, payFrequency: 'SEMI_MONTHLY', exemption: 'EXECUTIVE', ...extra }),
      payPeriod: { startDate: '2026-07-01', endDate: '2026-07-15' },
      entries: [],
    });

  it('pays each workday the higher of its share of the period and of the week', () => {
    // Eight of eleven workdays. $2,500 x 24 / 52 / 5 = $230.77 a day beats $2,500 / 11 = $227.27.
    expect(partial({ employedFrom: '2026-07-06' })).toBe(184_615);
    expect(partial({ employedThrough: '2026-07-03' })).toBe(69_231);
    expect(partial({ employedFrom: '2026-07-01', employedThrough: '2026-07-15' })).toBe(250_000);
  });

  it('never pays more than the full salary', () => {
    expect(partial({ employedFrom: '2026-07-02' })).toBe(230_769);
    expect(partial({ employedFrom: '2026-07-01' })).toBe(250_000);
  });

  it('covers only the workdays employed when hours are over it', () => {
    // Started Wednesday: $600 covers 24h of the 27h worked; the other 3h are at $25.
    const input = salaried(9, weekly(100_000, { employedFrom: '2026-07-08' }), { entries: days(MONDAY, [2, 3, 4], 9) });
    expect(gross(input)).toBe(67_500);
  });

  it('is rejected when the employee did not work there in the pay period', () => {
    expect(() => partial({ employedFrom: '2026-07-16' })).toThrow(/employed/);
    const early = salaried(8, weekly(100_000, { employedFrom: '2026-07-08' }));
    expect(() => gross(early)).toThrow(/employed/);
  });
});

describe('Salary input', () => {
  it('replaces every hourly rate', () => {
    const base = salaried(8, weekly(100_000));
    expect(() => gross({ ...base, baseRateMinor: 2000 })).toThrow(/salary/);
    expect(() => gross({ ...base, entries: base.entries.map((e) => ({ ...e, rateMinor: 2000 })) })).toThrow(/salary/);
    expect(() => gross({ ...base, entries: base.entries.map((e) => ({ ...e, paidByOutput: true })) })).toThrow(/salary/);
  });

  it('gives either the pay period or the annual amount, above zero', () => {
    const terms = { payFrequency: 'WEEKLY', exemption: 'NONE' } as const;
    expect(() => gross(salaried(8, terms))).toThrow(/amountMinor or annualMinor/);
    expect(() => gross(salaried(8, { ...terms, amountMinor: 1, annualMinor: 1 }))).toThrow(/amountMinor or annualMinor/);
    expect(() => gross(salaried(8, weekly(0)))).toThrow(/positive/);
  });

  it('must match the length of the pay period', () => {
    expect(() => gross(salaried(8, { amountMinor: 200_000, payFrequency: 'BIWEEKLY', exemption: 'NONE' }))).toThrow(/BIWEEKLY/);
  });
});
