import { describe, expect, it } from 'vitest';
import {
  createPolicyRuleSet,
  Money,
  PayrollEngine,
  Timecard,
  US_CA_JURISDICTION,
  US_FLSA_JURISDICTION,
  WorkInterval,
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
function week3(hoursPerDay: number): WorkInterval[] {
  return ['06', '07', '08', '09', '10'].map((d) => shift(`d${d}`, `2026-07-${d}`, hoursPerDay));
}

function policyFor(jurisdiction: JurisdictionPolicy) {
  return createPolicyRuleSet({
    jurisdiction,
    workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: TZ },
  });
}

function bonus(overrides: Partial<NondiscretionaryBonus> & { amountMinor: number }): NondiscretionaryBonus {
  const { amountMinor, ...rest } = overrides;
  return {
    id: 'bonus-1',
    amount: Money.fromMinorUnits(amountMinor, 'USD'),
    bonusType: 'PRODUCTION',
    paidOn: '2026-07-10',
    earnedWorkweekKeys: ['2026-07-06'],
    ...rest,
  };
}

function run(
  jurisdiction: JurisdictionPolicy,
  intervals: WorkInterval[],
  bonuses: NondiscretionaryBonus[],
  priorWorkweeks?: WorkweekHours[],
): PayStatement {
  const tc = Timecard.create({
    id: 'tc-bonus',
    employeeId: 'emp-bonus',
    hourlyRate: Money.fromMinorUnits(2000, 'USD'),
    intervals,
    bonuses,
    priorWorkweeks,
  });
  return engine.calculate(tc, policyFor(jurisdiction));
}

function trueUpLines(stmt: PayStatement) {
  return stmt.lines.filter((l) => l.category === 'BONUS_OVERTIME_TRUE_UP');
}

describe('Nondiscretionary bonus in the regular rate (FLSA 29 CFR §778.209-.210)', () => {
  it('adds bonus / hours x 0.5 per overtime hour for a bonus earned in the current workweek', () => {
    // 50h at $20 + $100 bonus. Regular rate = ($1000 + $100) / 50h = $22.
    // Pay = $1000 straight + $100 bonus + 10h x $22 x 0.5 = $1210.
    const stmt = run(US_FLSA_JURISDICTION, week3(10), [bonus({ amountMinor: 10000 })]);

    expect(stmt.totalsByCategory['NONDISCRETIONARY_BONUS']).toEqual({ minutes: 0, amountMinor: 10000 });
    const trueUps = trueUpLines(stmt);
    expect(trueUps).toHaveLength(1);
    expect(trueUps[0]).toMatchObject({
      workweekKey: '2026-07-06',
      minutes: 600,
      multiplier: '0.5',
      ruleId: 'FLSA_778_209_BONUS_REGULAR_RATE',
    });
    expect(trueUps[0]!.amount.minorUnits).toBe(1000);
    expect(stmt.grossPay.minorUnits).toBe(121000);
  });

  it('pays only the bonus itself when the week has no overtime', () => {
    const stmt = run(US_FLSA_JURISDICTION, week3(8), [bonus({ amountMinor: 10000 })]);
    expect(trueUpLines(stmt)).toHaveLength(0);
    expect(stmt.grossPay.minorUnits).toBe(80000 + 10000);
  });

  it('reports worked and overtime minutes per workweek for later true-ups', () => {
    const stmt = run(US_FLSA_JURISDICTION, week3(10), []);
    expect(stmt.workweekHours).toEqual([
      {
        workweekKey: '2026-07-06',
        workedMinutes: 3000,
        overtime: [{ multiplier: '1.5', minutes: 600 }],
        totalEarningsMinor: 110000,
      },
    ]);
    expect(stmt.revisedPriorWorkweeks).toEqual([]);
  });

  describe('true-up across prior workweeks', () => {
    const priorWorkweeks: WorkweekHours[] = [
      { workweekKey: '2026-06-22', workedMinutes: 2700, overtime: [{ multiplier: '1.5', minutes: 300 }] },
      { workweekKey: '2026-06-29', workedMinutes: 2400, overtime: [] },
    ];
    const quarterly = (allocation?: 'EQUAL_PER_WEEK' | 'EQUAL_PER_HOUR') =>
      bonus({
        amountMinor: 26000,
        earnedWorkweekKeys: ['2026-06-22', '2026-06-29', '2026-07-06'],
        allocation,
      });

    it('spreads the bonus equally per week and trues up overtime in each week it was earned', () => {
      // $260 / 3 weeks = $86.6667 a week.
      // 06-22: $86.6667 / 45h = $1.9259/hr x 0.5 x 5h = $4.8148 -> $4.81 (prior week)
      // 06-29: no overtime -> nothing owed
      // 07-06: $86.6667 / 50h = $1.7333/hr x 0.5 x 10h = $8.6667 -> $8.67
      const stmt = run(US_FLSA_JURISDICTION, week3(10), [quarterly()], priorWorkweeks);
      const byWeek = Object.fromEntries(trueUpLines(stmt).map((l) => [l.workweekKey, l.amount.minorUnits]));
      expect(byWeek).toEqual({ '2026-06-22': 481, '2026-07-06': 867 });
      expect(stmt.grossPay.minorUnits).toBe(110000 + 26000 + 481 + 867);

      const priorAudit = stmt.auditTrail.find(
        (e) => e.category === 'BONUS_OVERTIME_TRUE_UP' && e.workweekKey === '2026-06-22',
      );
      expect(priorAudit?.explanation).toContain('(prior workweek)');
      expect(priorAudit?.metadata?.isPriorWorkweek).toBe(true);
    });

    it('spreads the bonus equally per hour when asked', () => {
      // $260 / 135h = $1.9259/hr in every week.
      // 06-22: x 0.5 x 5h = $4.8148 -> $4.81; 07-06: x 0.5 x 10h = $9.6296 -> $9.63
      const stmt = run(US_FLSA_JURISDICTION, week3(10), [quarterly('EQUAL_PER_HOUR')], priorWorkweeks);
      const byWeek = Object.fromEntries(trueUpLines(stmt).map((l) => [l.workweekKey, l.amount.minorUnits]));
      expect(byWeek).toEqual({ '2026-06-22': 481, '2026-07-06': 963 });
    });

    it('accepts a prior statement\'s workweekHours as priorWorkweeks', () => {
      const priorWeek = [
        shift('p1', '2026-06-29', 12),
        shift('p2', '2026-06-30', 12),
        shift('p3', '2026-07-01', 12),
        shift('p4', '2026-07-02', 12),
      ];
      const prior = run(US_FLSA_JURISDICTION, priorWeek, []);
      expect(prior.workweekHours[0]).toMatchObject({ workedMinutes: 2880 });

      const stmt = run(
        US_FLSA_JURISDICTION,
        week3(8),
        [bonus({ amountMinor: 9600, earnedWorkweekKeys: ['2026-06-29', '2026-07-06'] })],
        [...prior.workweekHours],
      );
      // $48 to 06-29 / 48h = $1/hr x 0.5 x 8h OT = $4.00; 07-06 has no OT.
      expect(trueUpLines(stmt).map((l) => [l.workweekKey, l.amount.minorUnits])).toEqual([
        ['2026-06-29', 400],
      ]);
    });

    it('rejects a bonus week with no hours supplied', () => {
      expect(() =>
        run(US_FLSA_JURISDICTION, week3(10), [quarterly()], [priorWorkweeks[0]!]),
      ).toThrow(/workweek 2026-06-29.*priorWorkweeks/);
    });

    it('rejects prior hours for a workweek the pay run already covers', () => {
      expect(() =>
        run(US_FLSA_JURISDICTION, week3(10), [bonus({ amountMinor: 100 })], [
          { workweekKey: '2026-07-06', workedMinutes: 600, overtime: [] },
        ]),
      ).toThrow(/already has hours/);
    });

    it('rejects prior weeks with more overtime than worked time', () => {
      expect(() =>
        run(US_FLSA_JURISDICTION, week3(8), [], [
          { workweekKey: '2026-06-22', workedMinutes: 60, overtime: [{ multiplier: '1.5', minutes: 120 }] },
        ]),
      ).toThrow(/more overtime minutes than worked/);
    });
  });

  it('is independent of bonus order', () => {
    const a = bonus({ id: 'a', amountMinor: 5000 });
    const b = bonus({ id: 'b', amountMinor: 7000, bonusType: 'FLAT_SUM' });
    const s1 = run(US_FLSA_JURISDICTION, week3(10), [a, b]);
    const s2 = run(US_FLSA_JURISDICTION, week3(10), [b, a]);
    expect(s2.statementId).toBe(s1.statementId);
    expect(s2.grossPay.minorUnits).toBe(s1.grossPay.minorUnits);
  });

  it('rejects duplicate bonus ids and non-positive amounts', () => {
    expect(() => run(US_FLSA_JURISDICTION, week3(8), [bonus({ amountMinor: 100 }), bonus({ amountMinor: 200 })])).toThrow(
      /Duplicate bonus id/,
    );
    expect(() => run(US_FLSA_JURISDICTION, week3(8), [bonus({ amountMinor: 0 })])).toThrow(/must be positive/);
  });
});

describe('California flat-sum bonus (Alvarado v. Dart Container)', () => {
  it('divides a flat-sum bonus by non-overtime hours and pays the full 1.5x on overtime hours', () => {
    // 5 x 9h = 45h: 40h straight, 5h daily OT. $100 / 40h = $2.50/hr x 1.5 x 5h = $18.75.
    const stmt = run(US_CA_JURISDICTION, week3(9), [bonus({ amountMinor: 10000, bonusType: 'FLAT_SUM' })]);
    const trueUps = trueUpLines(stmt);
    expect(trueUps).toHaveLength(1);
    expect(trueUps[0]).toMatchObject({ minutes: 300, multiplier: '1.5', ruleId: 'CA_ALVARADO_FLAT_SUM_BONUS' });
    expect(trueUps[0]!.amount.minorUnits).toBe(1875);
  });

  it('uses the FLSA method for a production bonus in California', () => {
    // $100 / 45h = $2.2222/hr x 0.5 x 5h = $5.5556 -> $5.56
    const stmt = run(US_CA_JURISDICTION, week3(9), [bonus({ amountMinor: 10000, bonusType: 'PRODUCTION' })]);
    expect(trueUpLines(stmt)[0]).toMatchObject({ multiplier: '0.5', ruleId: 'FLSA_778_209_BONUS_REGULAR_RATE' });
    expect(trueUpLines(stmt)[0]!.amount.minorUnits).toBe(556);
  });

  it('pays the 2.0x multiplier on double-time hours', () => {
    // One 13h day: 8h straight, 4h at 1.5x, 1h at 2.0x. $80 / 8h = $10/hr.
    // 4h x $10 x 1.5 = $60; 1h x $10 x 2.0 = $20.
    const stmt = run(US_CA_JURISDICTION, [shift('mon', '2026-07-06', 13)], [
      bonus({ amountMinor: 8000, bonusType: 'FLAT_SUM' }),
    ]);
    expect(trueUpLines(stmt).map((l) => [l.multiplier, l.minutes, l.amount.minorUnits])).toEqual([
      ['1.5', 240, 6000],
      ['2', 60, 2000],
    ]);
  });

  it('can be switched back to the FLSA method with a policy override', () => {
    const tc = Timecard.create({
      id: 'tc-ca-override',
      employeeId: 'emp',
      hourlyRate: Money.fromMinorUnits(2000, 'USD'),
      intervals: week3(9),
      bonuses: [bonus({ amountMinor: 10000, bonusType: 'FLAT_SUM' })],
    });
    const policy = createPolicyRuleSet({
      jurisdiction: US_CA_JURISDICTION,
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: TZ },
      overrides: { overrideId: 'NO_ALVARADO', flatSumBonusOvertime: null },
    });
    const stmt = engine.calculate(tc, policy);
    expect(trueUpLines(stmt)[0]!.amount.minorUnits).toBe(556);
  });
});
