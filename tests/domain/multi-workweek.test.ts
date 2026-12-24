import { describe, expect, it } from 'vitest';
import {
  applyJurisdictionOverrides,
  createPolicyRuleSet,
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

function makeLocalShift(
  id: string,
  date: string,
  startHour: number,
  durationHours: number,
  utcOffsetHours: number,
  timezone: string,
  hourlyRateMinor?: number,
): WorkInterval {
  const startUtcMs = Date.UTC(
    Number(date.slice(0, 4)),
    Number(date.slice(5, 7)) - 1,
    Number(date.slice(8, 10)),
    startHour - utcOffsetHours,
    0,
    0,
  );
  const endUtcMs = startUtcMs + durationHours * 60 * 60 * 1000;
  return WorkInterval.create({
    id,
    startUtc: new Date(startUtcMs).toISOString(),
    endUtc: new Date(endUtcMs).toISOString(),
    timezone,
    kind: 'WORKED',
    hourlyRateMinor,
  });
}

describe('Biweekly & Multi-Workweek Boundary Isolation', () => {
  const engine = new PayrollEngine();

  it('FLSA: enforces 40h weekly cap independently per workweek (45h + 35h = 80h still yields 5h OT in Week 1)', () => {
    const policy = createPolicyRuleSet({
      jurisdiction: US_FLSA_JURISDICTION,
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/New_York' },
    });

    // Week 1 (2026-07-06): 5 * 9h = 45h -> 40h REG + 5h OVERTIME_WEEKLY
    // Week 2 (2026-07-13): 5 * 7h = 35h -> 35h REG + 0h OT
    const tc = Timecard.create({
      id: 'tc-biweekly-flsa',
      employeeId: 'emp-bw-1',
      hourlyRate: Money.fromMinorUnits(2000, 'USD'),
      intervals: [
        makeLocalShift('w1-mon', '2026-07-06', 8, 9, -4, 'America/New_York'),
        makeLocalShift('w1-tue', '2026-07-07', 8, 9, -4, 'America/New_York'),
        makeLocalShift('w1-wed', '2026-07-08', 8, 9, -4, 'America/New_York'),
        makeLocalShift('w1-thu', '2026-07-09', 8, 9, -4, 'America/New_York'),
        makeLocalShift('w1-fri', '2026-07-10', 8, 9, -4, 'America/New_York'),
        makeLocalShift('w2-mon', '2026-07-13', 8, 7, -4, 'America/New_York'),
        makeLocalShift('w2-tue', '2026-07-14', 8, 7, -4, 'America/New_York'),
        makeLocalShift('w2-wed', '2026-07-15', 8, 7, -4, 'America/New_York'),
        makeLocalShift('w2-thu', '2026-07-16', 8, 7, -4, 'America/New_York'),
        makeLocalShift('w2-fri', '2026-07-17', 8, 7, -4, 'America/New_York'),
      ],
    });

    const stmt = engine.calculate(tc, policy);
    expect(stmt.totalsByCategory['REGULAR']?.minutes).toBe(4500); // 75h
    expect(stmt.totalsByCategory['OVERTIME_WEEKLY']?.minutes).toBe(300); // 5h (Week 1 only)
    // 75*$20 + 5*$30 = $1500 + $150 = $1650.00
    expect(stmt.grossPay.minorUnits).toBe(165000);
  });

  it('CA: resets 7th consecutive workday streak cleanly at the workweek boundary', () => {
    const policy = createPolicyRuleSet({
      jurisdiction: CA_OVERTIME_ONLY,
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/Los_Angeles' },
    });

    // 8 consecutive calendar days spanning two Mon-Sun workweeks:
    // Week 1 (2026-07-06): Tue-Sun (6 days * 6h = 36h) -> only 6 days in Week 1 -> 0 7th-day OT
    // Week 2 (2026-07-13): Mon-Tue (2 days * 6h = 12h) -> streak resets at workweek start -> 0 7th-day OT
    const dates = [
      '2026-07-07', // W1 Tue
      '2026-07-08', // W1 Wed
      '2026-07-09', // W1 Thu
      '2026-07-10', // W1 Fri
      '2026-07-11', // W1 Sat
      '2026-07-12', // W1 Sun
      '2026-07-13', // W2 Mon (new workweek)
      '2026-07-14', // W2 Tue
    ];
    const tc = Timecard.create({
      id: 'tc-biweekly-ca-reset',
      employeeId: 'emp-bw-2',
      hourlyRate: Money.fromMinorUnits(2000, 'USD'),
      intervals: dates.map((d, idx) =>
        makeLocalShift(`d-${idx + 1}`, d, 8, 6, -7, 'America/Los_Angeles'),
      ),
    });

    const stmt = engine.calculate(tc, policy);
    expect(stmt.totalsByCategory['REGULAR']?.minutes).toBe(2880); // 48h all regular
    expect(stmt.totalsByCategory['OVERTIME_7TH_DAY']).toBeUndefined();
    expect(stmt.totalsByCategory['OVERTIME_WEEKLY']).toBeUndefined();
    expect(stmt.grossPay.minorUnits).toBe(96000); // 48 * $20
  });

  it('FLSA multi-rate: isolates weighted-average regular rate per workweek', () => {
    const policy = createPolicyRuleSet({
      jurisdiction: US_FLSA_JURISDICTION,
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/New_York' },
    });

    // Week 1: 30h @ $20 + 20h @ $30 = 50h -> weighted regular rate $24/hr -> $1320.00
    // Week 2: 45h @ $20 only -> single rate $20/hr -> 40*$20 + 5*$30 = $950.00
    // Total gross = $1320 + $950 = $2270.00 (227000 minor)
    const tc = Timecard.create({
      id: 'tc-biweekly-multirate',
      employeeId: 'emp-bw-3',
      hourlyRate: Money.fromMinorUnits(2000, 'USD'),
      intervals: [
        makeLocalShift('w1-1', '2026-07-06', 8, 10, -4, 'America/New_York', 2000),
        makeLocalShift('w1-2', '2026-07-07', 8, 10, -4, 'America/New_York', 2000),
        makeLocalShift('w1-3', '2026-07-08', 8, 10, -4, 'America/New_York', 2000),
        makeLocalShift('w1-4', '2026-07-09', 8, 10, -4, 'America/New_York', 3000),
        makeLocalShift('w1-5', '2026-07-10', 8, 10, -4, 'America/New_York', 3000),
        makeLocalShift('w2-1', '2026-07-13', 8, 9, -4, 'America/New_York', 2000),
        makeLocalShift('w2-2', '2026-07-14', 8, 9, -4, 'America/New_York', 2000),
        makeLocalShift('w2-3', '2026-07-15', 8, 9, -4, 'America/New_York', 2000),
        makeLocalShift('w2-4', '2026-07-16', 8, 9, -4, 'America/New_York', 2000),
        makeLocalShift('w2-5', '2026-07-17', 8, 9, -4, 'America/New_York', 2000),
      ],
    });

    const stmt = engine.calculate(tc, policy);
    expect(stmt.grossPay.minorUnits).toBe(227000);
    const rrAudits = stmt.auditTrail.filter((a) => a.ruleId === 'WEIGHTED_AVERAGE_REGULAR_RATE');
    expect(rrAudits).toHaveLength(1);
    expect(rrAudits[0]?.workweekKey).toBe('2026-07-06');
  });
});
