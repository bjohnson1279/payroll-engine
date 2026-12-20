import { describe, expect, it } from 'vitest';
import {
  applyJurisdictionOverrides,
  createPolicyRuleSet,
  Money,
  PayrollEngine,
  PR_JURISDICTION,
  Timecard,
  US_AK_JURISDICTION,
  US_CO_JURISDICTION,
  WorkInterval,
} from '../../src/domain/index.js';

function makeLocalInterval(
  id: string,
  date: string,
  startHour: number,
  durationHours: number,
  utcOffsetHours: number,
  timezone: string,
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
  });
}

describe('Configurable Daily-OT & Rest-Day Jurisdiction Profiles (US-AK, US-CO, PR)', () => {
  const engine = new PayrollEngine();

  it('US-AK: applies 8h/day 1.5x OT and supports small-employer (<4 employees) exemption override', () => {
    const akPolicy = createPolicyRuleSet({
      jurisdiction: US_AK_JURISDICTION,
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/Anchorage' },
    });

    const tc = Timecard.create({
      id: 'tc-ak-1',
      employeeId: 'emp-ak-1',
      hourlyRate: Money.fromMinorUnits(2000, 'USD'),
      intervals: [makeLocalInterval('mon', '2026-07-06', 8, 10, -8, 'America/Anchorage')],
    });

    const stmt = engine.calculate(tc, akPolicy);
    expect(stmt.totalsByCategory['REGULAR']?.minutes).toBe(480);
    expect(stmt.totalsByCategory['OVERTIME_DAILY']?.minutes).toBe(120);
    expect(stmt.grossPay.minorUnits).toBe(22000); // 8*20 + 2*30

    // Small-employer override (<4 employees exempt from AK daily OT)
    const smallEmployerAk = createPolicyRuleSet({
      jurisdiction: applyJurisdictionOverrides(US_AK_JURISDICTION, {
        overrideId: 'AK_SMALL_EMPLOYER_EXEMPTION',
        employerCoverage: {
          employeeCount: 3,
          minEmployeesForDailyOvertime: 4,
          ruleId: 'AK_AS_23_10_060_SMALL_EMPLOYER',
        },
      }),
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/Anchorage' },
    });

    const smallStmt = engine.calculate(tc, smallEmployerAk);
    expect(smallStmt.totalsByCategory['REGULAR']?.minutes).toBe(600);
    expect(smallStmt.totalsByCategory['OVERTIME_DAILY']).toBeUndefined();
    expect(smallStmt.grossPay.minorUnits).toBe(20000); // 10*20
    expect(
      smallStmt.auditTrail.some((e) => e.ruleId === 'AK_AS_23_10_060_SMALL_EMPLOYER'),
    ).toBe(true);
  });

  it('US-CO: applies 12h/day 1.5x COMPS daily overtime threshold', () => {
    const coPolicy = createPolicyRuleSet({
      jurisdiction: US_CO_JURISDICTION,
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/Denver' },
    });

    // Mon: 11h (under 12h -> all regular), Tue: 14h (12h regular + 2h daily OT)
    const tc = Timecard.create({
      id: 'tc-co-1',
      employeeId: 'emp-co-1',
      hourlyRate: Money.fromMinorUnits(2000, 'USD'),
      intervals: [
        makeLocalInterval('mon', '2026-07-06', 8, 11, -6, 'America/Denver'),
        makeLocalInterval('tue', '2026-07-07', 8, 14, -6, 'America/Denver'),
      ],
    });

    const stmt = engine.calculate(tc, coPolicy);
    expect(stmt.totalsByCategory['REGULAR']?.minutes).toBe(1380); // 11h + 12h = 23h
    expect(stmt.totalsByCategory['OVERTIME_DAILY']?.minutes).toBe(120); // 2h
    // 23*20 + 2*30 = 460 + 60 = $520.00
    expect(stmt.grossPay.minorUnits).toBe(52000);
  });

  it('PR: applies 8h/day 1.5x and 7th consecutive rest-day 1.5x overtime', () => {
    const prPolicy = createPolicyRuleSet({
      jurisdiction: PR_JURISDICTION,
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/Puerto_Rico' },
    });

    const dates = [
      '2026-07-06',
      '2026-07-07',
      '2026-07-08',
      '2026-07-09',
      '2026-07-10',
      '2026-07-11',
      '2026-07-12',
    ];
    // Mon-Sat: 6h/day (36h reg), Sun (7th consecutive rest day): 5h -> 5h @ 1.5x
    const tc = Timecard.create({
      id: 'tc-pr-1',
      employeeId: 'emp-pr-1',
      hourlyRate: Money.fromMinorUnits(1500, 'USD'), // $15/hr
      intervals: dates.map((d, idx) =>
        makeLocalInterval(`pr-${idx + 1}`, d, 8, idx === 6 ? 5 : 6, -4, 'America/Puerto_Rico'),
      ),
    });

    const stmt = engine.calculate(tc, prPolicy);
    expect(stmt.totalsByCategory['REGULAR']?.minutes).toBe(2160); // 36h
    expect(stmt.totalsByCategory['OVERTIME_7TH_DAY']?.minutes).toBe(300); // 5h rest day
    expect(stmt.totalsByCategory['OVERTIME_WEEKLY']).toBeUndefined();
    // 36*$15 + 5*$22.50 = $540 + $112.50 = $652.50
    expect(stmt.grossPay.minorUnits).toBe(65250);
  });
});
