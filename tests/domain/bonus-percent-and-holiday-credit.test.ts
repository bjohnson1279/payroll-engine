import { describe, expect, it } from 'vitest';
import {
  createPolicyRuleSet,
  Money,
  PayrollEngine,
  Timecard,
  US_CA_JURISDICTION,
  US_FLSA_JURISDICTION,
  WorkInterval,
  type HolidayPolicyConfig,
  type JurisdictionPolicy,
  type NondiscretionaryBonus,
  type PayStatement,
  type WorkweekHours,
} from '../../src/domain/index.js';

const TZ = 'America/Los_Angeles';
const engine = new PayrollEngine();

/** Shift starting 08:00 local (PDT, UTC-7) on a July 2026 date. */
function shift(id: string, date: string, hours: number): WorkInterval {
  const start = Date.UTC(
    Number(date.slice(0, 4)),
    Number(date.slice(5, 7)) - 1,
    Number(date.slice(8, 10)),
    15,
  );
  return WorkInterval.create({
    id,
    startUtc: new Date(start).toISOString(),
    endUtc: new Date(start + hours * 3_600_000).toISOString(),
    timezone: TZ,
    kind: 'WORKED',
  });
}

/** Week of 2026-07-06 (Mon-Fri), `hoursPerDay` each day. */
function week(hoursPerDay: number): WorkInterval[] {
  return ['06', '07', '08', '09', '10'].map((d) => shift(`d${d}`, `2026-07-${d}`, hoursPerDay));
}

/** Holiday Monday 2026-07-06 worked 8h, then Tue-Fri 9h a day: 44h, 4h weekly overtime. */
function holidayWeek(): WorkInterval[] {
  return [
    shift('mon', '2026-07-06', 8),
    ...['07', '08', '09', '10'].map((d) => shift(`d${d}`, `2026-07-${d}`, 9)),
  ];
}

const OFFSET_HOLIDAY = (multiplier: string, extra: Partial<HolidayPolicyConfig> = {}) => ({
  holidayDates: ['2026-07-06'],
  workedHolidayMultiplier: multiplier,
  creditMode: 'OFFSET_WEEKLY_OT' as const,
  ...extra,
});

function run(params: {
  jurisdiction?: JurisdictionPolicy;
  intervals: WorkInterval[];
  bonuses?: NondiscretionaryBonus[];
  priorWorkweeks?: WorkweekHours[];
  holiday?: Partial<HolidayPolicyConfig>;
  carryInIntervalIds?: string[];
}): PayStatement {
  const tc = Timecard.create({
    id: 'tc-pct',
    employeeId: 'emp-pct',
    hourlyRate: Money.fromMinorUnits(2000, 'USD'),
    intervals: params.intervals,
    carryInIntervalIds: params.carryInIntervalIds,
    bonuses: params.bonuses,
    priorWorkweeks: params.priorWorkweeks,
  });
  const policy = createPolicyRuleSet({
    jurisdiction: params.jurisdiction ?? US_FLSA_JURISDICTION,
    workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: TZ },
    holiday: params.holiday,
  });
  return engine.calculate(tc, policy);
}

function percentBonus(percentOfEarnings: string, overrides: Partial<NondiscretionaryBonus> = {}): NondiscretionaryBonus {
  return {
    id: 'pct',
    bonusType: 'PERCENT_OF_TOTAL_EARNINGS',
    percentOfEarnings,
    paidOn: '2026-07-10',
    earnedWorkweekKeys: ['2026-07-06'],
    ...overrides,
  };
}

function amountBonus(amountMinor: number, overrides: Partial<NondiscretionaryBonus> = {}): NondiscretionaryBonus {
  return {
    id: 'flat',
    amount: Money.fromMinorUnits(amountMinor, 'USD'),
    bonusType: 'PRODUCTION',
    paidOn: '2026-07-10',
    earnedWorkweekKeys: ['2026-07-06'],
    ...overrides,
  };
}

const linesOf = (stmt: PayStatement, category: string) =>
  stmt.lines.filter((l) => l.category === category);

describe('Bonus figured as a percentage of total earnings (29 CFR 778.210)', () => {
  it('pays the percentage of straight-time plus overtime earnings, with no true-up', () => {
    // 50h at $20: $1000 straight + 10h x $10 premium = $1100. 10% = $110.
    const stmt = run({ intervals: week(10), bonuses: [percentBonus('10')] });

    const bonusLines = linesOf(stmt, 'NONDISCRETIONARY_BONUS');
    expect(bonusLines).toHaveLength(1);
    expect(bonusLines[0]).toMatchObject({ ruleId: 'FLSA_778_210_PERCENT_OF_TOTAL_EARNINGS' });
    expect(bonusLines[0]!.amount.minorUnits).toBe(11000);
    expect(linesOf(stmt, 'BONUS_OVERTIME_TRUE_UP')).toHaveLength(0);
    expect(stmt.grossPay.minorUnits).toBe(110000 + 11000);

    const audit = stmt.auditTrail.find((e) => e.ruleId === 'FLSA_778_210_PERCENT_OF_TOTAL_EARNINGS' && e.category === 'POLICY_DECISION');
    expect(audit?.explanation).toContain('no true-up is owed');
    expect(audit?.metadata?.earningsMinor).toBe(110000);
  });

  it('matches what the true-up method pays for the same bonus amount', () => {
    // A $110 production bonus by the true-up method: $1100 + $110 + 10h x ($110/50h) x 0.5 = $1221.
    // The same $110 as 10% of earnings pays $1210: the overtime on it is already inside the $110.
    const pct = run({ intervals: week(10), bonuses: [percentBonus('10')] });
    const flat = run({ intervals: week(10), bonuses: [amountBonus(11000)] });
    expect(flat.grossPay.minorUnits - pct.grossPay.minorUnits).toBe(1100);
  });

  it('sums each earned week, taking prior weeks from totalEarningsMinor', () => {
    const stmt = run({
      intervals: week(8),
      bonuses: [percentBonus('5', { earnedWorkweekKeys: ['2026-06-29', '2026-07-06'] })],
      priorWorkweeks: [
        {
          workweekKey: '2026-06-29',
          workedMinutes: 2700,
          overtime: [{ multiplier: '1.5', minutes: 300 }],
          totalEarningsMinor: 95000,
        },
      ],
    });
    // 5% x ($950 + $800) = $87.50
    expect(linesOf(stmt, 'NONDISCRETIONARY_BONUS')[0]!.amount.minorUnits).toBe(8750);
    expect(linesOf(stmt, 'BONUS_OVERTIME_TRUE_UP')).toHaveLength(0);
    // Nothing about the prior week changed.
    expect(stmt.revisedPriorWorkweeks).toEqual([]);
  });

  it('rejects a prior week without totalEarningsMinor', () => {
    expect(() =>
      run({
        intervals: week(8),
        bonuses: [percentBonus('5', { earnedWorkweekKeys: ['2026-06-29', '2026-07-06'] })],
        priorWorkweeks: [{ workweekKey: '2026-06-29', workedMinutes: 2400, overtime: [] }],
      }),
    ).toThrow(/no totalEarningsMinor/);
  });

  it("counts another bonus's overtime true-up in the base", () => {
    // $100 production bonus: true-up 10h x ($100/50h) x 0.5 = $10. Base = $1100 + $10.
    const stmt = run({ intervals: week(10), bonuses: [percentBonus('10'), amountBonus(10000)] });
    const pctLine = linesOf(stmt, 'NONDISCRETIONARY_BONUS').find(
      (l) => l.ruleId === 'FLSA_778_210_PERCENT_OF_TOTAL_EARNINGS',
    );
    expect(pctLine!.amount.minorUnits).toBe(11100);
    expect(stmt.workweekHours[0]!.totalEarningsMinor).toBe(111000);
  });

  it('leaves PTO and a creditable holiday premium out of the base, without deducting the credit', () => {
    // Holiday worked at 2.0x (premium excluded from the regular rate, 7(e)(6)); 44h worked.
    // Straight time 44h x $20 = $880; overtime premium 4h x $10 = $40 (paid, then credited).
    // Base = $920; the $160 holiday premium and the -$40 credit are not in it.
    const stmt = run({
      intervals: [
        ...holidayWeek(),
        WorkInterval.create({
          id: 'pto-sat',
          startUtc: '2026-07-11T15:00:00Z',
          endUtc: '2026-07-11T19:00:00Z',
          timezone: TZ,
          kind: 'PTO',
        }),
      ],
      holiday: OFFSET_HOLIDAY('2.0'),
      bonuses: [percentBonus('10')],
    });
    expect(stmt.workweekHours[0]!.totalEarningsMinor).toBe(92000);
    expect(linesOf(stmt, 'NONDISCRETIONARY_BONUS')[0]!.amount.minorUnits).toBe(9200);
  });

  it('includes carry-in hours from the earlier pay period in the week', () => {
    // Mon-Tue carried in (paid last period), Wed-Fri this period; 50h, 10h overtime on Fri/Thu.
    const stmt = run({
      intervals: week(10),
      carryInIntervalIds: ['d06', 'd07'],
      bonuses: [percentBonus('10')],
    });
    expect(stmt.workweekHours[0]!.totalEarningsMinor).toBe(110000);
    expect(linesOf(stmt, 'NONDISCRETIONARY_BONUS')[0]!.amount.minorUnits).toBe(11000);
  });

  it('pays no extra overtime in California either (Lemm v. Ecolab)', () => {
    // 5 x 9h: 40h straight + 5h daily OT. Earnings $800 + 5h x $30 = $950.
    const stmt = run({ jurisdiction: US_CA_JURISDICTION, intervals: week(9), bonuses: [percentBonus('10')] });
    expect(linesOf(stmt, 'NONDISCRETIONARY_BONUS')[0]!.amount.minorUnits).toBe(9500);
    expect(linesOf(stmt, 'BONUS_OVERTIME_TRUE_UP')).toHaveLength(0);
  });

  it('validates the percentage bonus fields', () => {
    const base = { intervals: week(8) };
    expect(() => run({ ...base, bonuses: [percentBonus('0')] })).toThrow(/above 0 and at most 100/);
    expect(() => run({ ...base, bonuses: [percentBonus('150')] })).toThrow(/above 0 and at most 100/);
    expect(() => run({ ...base, bonuses: [percentBonus('ten')] })).toThrow(/above 0 and at most 100/);
    expect(() =>
      run({ ...base, bonuses: [percentBonus('10', { amount: Money.fromMinorUnits(100, 'USD') })] }),
    ).toThrow(/not an amount/);
    expect(() => run({ ...base, bonuses: [percentBonus('10', { allocation: 'EQUAL_PER_HOUR' })] })).toThrow(
      /allocation does not apply/,
    );
    expect(() => run({ ...base, bonuses: [amountBonus(100, { percentOfEarnings: '10' })] })).toThrow(
      /only applies to bonusType PERCENT_OF_TOTAL_EARNINGS/,
    );
    expect(() => run({ ...base, bonuses: [amountBonus(100, { amount: undefined })] })).toThrow(/must be positive/);
  });
});

describe('Crediting unused holiday premium against the bonus overtime true-up (FLSA 7(h)(2))', () => {
  it('offsets the true-up with holiday premium the week left unused', () => {
    // Holiday at 2.0x: $160 premium; $40 of it covers the 4h weekly OT premium, $120 unused.
    // $440 bonus / 44h = $10/hr; true-up 4h x $10 x 0.5 = $20, fully covered by the unused $120.
    const stmt = run({ intervals: holidayWeek(), holiday: OFFSET_HOLIDAY('2.0'), bonuses: [amountBonus(44000)] });

    expect(linesOf(stmt, 'BONUS_OVERTIME_TRUE_UP')[0]!.amount.minorUnits).toBe(2000);
    const credits = linesOf(stmt, 'HOLIDAY_CREDIT_OFFSET');
    expect(credits.map((l) => [l.ruleId, l.amount.minorUnits])).toEqual([
      ['FLSA_7E6_7H_HOLIDAY_CREDIT_OFFSET', -4000],
      ['FLSA_7H2_HOLIDAY_CREDIT_VS_BONUS_OVERTIME', -2000],
    ]);
    expect(stmt.ledger.totalCreditsAppliedMinor).toBe(-6000);
    // 36h x $20 + 8h x $40 + 4h x $10 OT premium - $40 + $440 + $20 - $20
    expect(stmt.grossPay.minorUnits).toBe(72000 + 32000 + 4000 - 4000 + 44000);
    expect(stmt.workweekHours[0]).toMatchObject({
      overtime: [{ multiplier: '1.5', minutes: 240, creditableMinutes: 240 }],
      unusedHolidayCreditMinor: 10000,
    });

    const audit = stmt.auditTrail.find((e) => e.ruleId === 'FLSA_7H2_HOLIDAY_CREDIT_VS_BONUS_OVERTIME');
    expect(audit?.explanation).toContain('$100.0000 of the premium remains unused');
  });

  it('credits no more than the unused premium', () => {
    // Holiday at 1.5x: $80 premium, $40 used on the weekly OT, $40 left.
    // $2200 bonus / 44h = $50/hr; true-up 4h x $50 x 0.5 = $100; credit capped at $40.
    const stmt = run({ intervals: holidayWeek(), holiday: OFFSET_HOLIDAY('1.5'), bonuses: [amountBonus(220000)] });
    const bonusCredit = linesOf(stmt, 'HOLIDAY_CREDIT_OFFSET').find(
      (l) => l.ruleId === 'FLSA_7H2_HOLIDAY_CREDIT_VS_BONUS_OVERTIME',
    );
    expect(bonusCredit!.amount.minorUnits).toBe(-4000);
    expect(stmt.workweekHours[0]!.unusedHolidayCreditMinor).toBe(0);
  });

  it('shares the unused premium across bonuses in the same pay run', () => {
    const stmt = run({
      intervals: holidayWeek(),
      holiday: OFFSET_HOLIDAY('1.5'),
      bonuses: [amountBonus(220000, { id: 'a' }), amountBonus(220000, { id: 'b' })],
    });
    const bonusCredits = linesOf(stmt, 'HOLIDAY_CREDIT_OFFSET').filter(
      (l) => l.ruleId === 'FLSA_7H2_HOLIDAY_CREDIT_VS_BONUS_OVERTIME',
    );
    expect(bonusCredits.map((l) => l.amount.minorUnits)).toEqual([-4000]);
  });

  it('does not credit in STACK or NON_PYRAMIDING mode', () => {
    for (const creditMode of ['STACK', 'NON_PYRAMIDING'] as const) {
      const stmt = run({
        intervals: holidayWeek(),
        holiday: { ...OFFSET_HOLIDAY('2.0'), creditMode },
        bonuses: [amountBonus(44000)],
      });
      expect(linesOf(stmt, 'HOLIDAY_CREDIT_OFFSET')).toHaveLength(0);
      expect(stmt.workweekHours[0]!.unusedHolidayCreditMinor).toBeUndefined();
      expect(stmt.workweekHours[0]!.overtime.every((o) => o.creditableMinutes === undefined)).toBe(true);
    }
  });

  it('only credits overtime categories the policy allows', () => {
    // California, production bonus: Tue-Fri 9h = 4h daily OT, not creditable by default.
    const daily = (extra: Partial<HolidayPolicyConfig>) =>
      run({
        jurisdiction: US_CA_JURISDICTION,
        intervals: holidayWeek(),
        holiday: OFFSET_HOLIDAY('2.0', extra),
        bonuses: [amountBonus(44000)],
      });
    const credited = (stmt: PayStatement) =>
      linesOf(stmt, 'HOLIDAY_CREDIT_OFFSET').filter((l) => l.ruleId === 'FLSA_7H2_HOLIDAY_CREDIT_VS_BONUS_OVERTIME');

    expect(credited(daily({}))).toHaveLength(0);
    // $440 / 44h = $10/hr x 0.5 x 4h = $20.
    expect(credited(daily({ creditAgainstDailyOvertime: true })).map((l) => l.amount.minorUnits)).toEqual([-2000]);
  });

  it('does not credit a California flat-sum (Alvarado) true-up, and says why', () => {
    const stmt = run({
      jurisdiction: US_CA_JURISDICTION,
      intervals: holidayWeek(),
      holiday: OFFSET_HOLIDAY('2.0', { creditAgainstDailyOvertime: true }),
      bonuses: [amountBonus(44000, { bonusType: 'FLAT_SUM' })],
    });
    expect(
      linesOf(stmt, 'HOLIDAY_CREDIT_OFFSET').filter((l) => l.ruleId === 'FLSA_7H2_HOLIDAY_CREDIT_VS_BONUS_OVERTIME'),
    ).toHaveLength(0);
    const note = stmt.auditTrail.find((e) => e.ruleId === 'FLSA_7H2_HOLIDAY_CREDIT_VS_BONUS_OVERTIME');
    expect(note?.explanation).toContain('not credited');
  });

  it('credits a prior week from its stored record and returns the revised record', () => {
    const prior: WorkweekHours = {
      workweekKey: '2026-06-29',
      workedMinutes: 2640,
      overtime: [{ multiplier: '1.5', minutes: 240, creditableMinutes: 240 }],
      totalEarningsMinor: 92000,
      unusedHolidayCreditMinor: 1500,
    };
    // $880 to the prior week / 44h = $20/hr x 0.5 x 4h = $40 true-up; $15 credited.
    const stmt = run({
      intervals: week(8),
      holiday: { ...OFFSET_HOLIDAY('2.0'), holidayDates: [] },
      bonuses: [amountBonus(88000, { earnedWorkweekKeys: ['2026-06-29'] })],
      priorWorkweeks: [prior],
    });
    const trueUp = linesOf(stmt, 'BONUS_OVERTIME_TRUE_UP');
    expect(trueUp.map((l) => [l.workweekKey, l.amount.minorUnits])).toEqual([['2026-06-29', 4000]]);
    expect(linesOf(stmt, 'HOLIDAY_CREDIT_OFFSET').map((l) => [l.workweekKey, l.amount.minorUnits])).toEqual([
      ['2026-06-29', -1500],
    ]);
    expect(stmt.revisedPriorWorkweeks).toEqual([
      { ...prior, totalEarningsMinor: 92000 + 4000, unusedHolidayCreditMinor: 0 },
    ]);
  });

  it('rejects a bad stored record', () => {
    expect(() =>
      run({
        intervals: week(8),
        priorWorkweeks: [
          { workweekKey: '2026-06-29', workedMinutes: 600, overtime: [{ multiplier: '1.5', minutes: 60, creditableMinutes: 90 }] },
        ],
      }),
    ).toThrow(/creditableMinutes/);
    expect(() =>
      run({
        intervals: week(8),
        priorWorkweeks: [{ workweekKey: '2026-06-29', workedMinutes: 600, overtime: [], unusedHolidayCreditMinor: -1 }],
      }),
    ).toThrow(/unusedHolidayCreditMinor/);
  });
});
