import { describe, expect, it } from 'vitest';
import {
  createPolicyRuleSet,
  Money,
  PayrollEngine,
  Timecard,
  US_FLSA_JURISDICTION,
  WorkInterval,
} from '../../src/domain/index.js';

function makeEtShift(
  id: string,
  date: string,
  startHour: number,
  durationHours: number,
  hourlyRateMinor?: number,
  kind: 'WORKED' | 'UNWORKED_HOLIDAY' = 'WORKED',
): WorkInterval {
  const startUtcMs = Date.UTC(
    Number(date.slice(0, 4)),
    Number(date.slice(5, 7)) - 1,
    Number(date.slice(8, 10)),
    startHour + 4,
    0,
    0,
  );
  const endUtcMs = startUtcMs + durationHours * 60 * 60 * 1000;
  return WorkInterval.create({
    id,
    startUtc: new Date(startUtcMs).toISOString(),
    endUtc: new Date(endUtcMs).toISOString(),
    timezone: 'America/New_York',
    kind,
    hourlyRateMinor,
  });
}

describe('FLSA Weighted-Average Regular Rate & Unworked Holiday Regular-Rate Inclusion', () => {
  const engine = new PayrollEngine();

  it('computes FLSA 29 CFR §778.115 weighted-average regular rate across multiple job rates', () => {
    const policy = createPolicyRuleSet({
      jurisdiction: US_FLSA_JURISDICTION,
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/New_York' },
    });

    // Mon-Wed: 3 * 10h = 30h @ $20/hr ($600 straight-time)
    // Thu-Fri: 2 * 10h = 20h @ $30/hr ($600 straight-time)
    // Total worked = 50h; total straight-time = $1200 -> weighted regular rate = $24.00/hr
    // Weekly OT (10h) half-time premium = 10h * $24.00 * 0.5 = $120.00
    // Total gross = $1200.00 + $120.00 = $1320.00 (132000 minor)
    const tc = Timecard.create({
      id: 'tc-multi-rate-1',
      employeeId: 'emp-mr-1',
      hourlyRate: Money.fromMinorUnits(2000, 'USD'),
      intervals: [
        makeEtShift('mon', '2026-07-06', 8, 10, 2000),
        makeEtShift('tue', '2026-07-07', 8, 10, 2000),
        makeEtShift('wed', '2026-07-08', 8, 10, 2000),
        makeEtShift('thu', '2026-07-09', 8, 10, 3000),
        makeEtShift('fri', '2026-07-10', 8, 10, 3000),
      ],
    });

    const stmt = engine.calculate(tc, policy);
    expect(stmt.totalsByCategory['REGULAR']?.minutes).toBe(2400); // 40h
    expect(stmt.totalsByCategory['OVERTIME_WEEKLY']?.minutes).toBe(600); // 10h
    expect(stmt.grossPay.minorUnits).toBe(132000);
    expect(
      stmt.auditTrail.some((e) => e.ruleId === 'WEIGHTED_AVERAGE_REGULAR_RATE'),
    ).toBe(true);
  });

  it('includes unworked holiday pay in regular rate when unworkedHolidayIncludedInRegularRate is true', () => {
    const excludedPolicy = createPolicyRuleSet({
      jurisdiction: US_FLSA_JURISDICTION,
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/New_York' },
      holiday: {
        holidayDates: ['2026-07-06'],
        unworkedHolidayCountsTowardOvertime: false,
        unworkedHolidayIncludedInRegularRate: false,
      },
    });

    const includedPolicy = createPolicyRuleSet({
      jurisdiction: US_FLSA_JURISDICTION,
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/New_York' },
      holiday: {
        holidayDates: ['2026-07-06'],
        unworkedHolidayCountsTowardOvertime: false,
        unworkedHolidayIncludedInRegularRate: true,
      },
    });

    // Mon: 8h UNWORKED_HOLIDAY @ $20/hr ($160)
    // Tue-Sat: 5 * 9.6h? Use cleaner: Tue-Fri 10h (40h) + Sat 8h = 48h WORKED @ $20/hr
    // Excluded: regular rate = $20/hr -> gross = $160 + $960 + 8*$10 = $1200.00 (120000)
    // Included: regular rate = ($960 + $160)/48 = $23.3333.../hr -> 8h OT premium = 8 * (1120/48) * 0.5 = $93.3333... -> $93.33
    //   gross = $160 + $960 + $93.33 = $1213.33 (121333)
    const tc = Timecard.create({
      id: 'tc-unworked-rr',
      employeeId: 'emp-rr-2',
      hourlyRate: Money.fromMinorUnits(2000, 'USD'),
      intervals: [
        makeEtShift('mon-hol', '2026-07-06', 8, 8, undefined, 'UNWORKED_HOLIDAY'),
        makeEtShift('tue', '2026-07-07', 8, 10),
        makeEtShift('wed', '2026-07-08', 8, 10),
        makeEtShift('thu', '2026-07-09', 8, 10),
        makeEtShift('fri', '2026-07-10', 8, 10),
        makeEtShift('sat', '2026-07-11', 8, 8),
      ],
    });

    const excludedStmt = engine.calculate(tc, excludedPolicy);
    expect(excludedStmt.grossPay.minorUnits).toBe(120000);

    const includedStmt = engine.calculate(tc, includedPolicy);
    expect(includedStmt.grossPay.minorUnits).toBe(121333);
    expect(
      includedStmt.auditTrail.some((e) => e.ruleId === 'WEIGHTED_AVERAGE_REGULAR_RATE'),
    ).toBe(true);
  });
});
