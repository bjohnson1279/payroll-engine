import { describe, expect, it } from 'vitest';
import {
  createPolicyRuleSet,
  Money,
  PayrollEngine,
  Timecard,
  US_FLSA_JURISDICTION,
  WorkInterval,
} from '../../src/domain/index.js';

function makeEtInterval(
  id: string,
  date: string,
  startHour: number,
  durationMinutes: number,
  kind: 'WORKED' | 'UNWORKED_HOLIDAY' | 'PTO' = 'WORKED',
): WorkInterval {
  // July 2026 is EDT (UTC-4)
  const startUtcMs = Date.UTC(
    Number(date.slice(0, 4)),
    Number(date.slice(5, 7)) - 1,
    Number(date.slice(8, 10)),
    startHour + 4,
    0,
    0,
  );
  const endUtcMs = startUtcMs + durationMinutes * 60_000;
  return WorkInterval.create({
    id,
    startUtc: new Date(startUtcMs).toISOString(),
    endUtc: new Date(endUtcMs).toISOString(),
    timezone: 'America/New_York',
    kind,
  });
}

describe('US-FLSA Baseline, 40h Boundary, PTO/Holiday Exclusion & Override Hooks', () => {
  const engine = new PayrollEngine();
  const basePolicy = createPolicyRuleSet({
    jurisdiction: US_FLSA_JURISDICTION,
    workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/New_York' },
  });

  it('handles 39.9h vs 40.0h vs 42.5h FLSA weekly boundary precisely', () => {
    const rate = Money.fromMinorUnits(2000, 'USD'); // $20.00/hr

    // 39.9h = 2394 minutes (Mon-Thu 8h = 1920m, Fri 7.9h = 474m) -> 0 OT
    const tc399 = Timecard.create({
      id: 'tc-flsa-399',
      employeeId: 'emp-flsa-1',
      hourlyRate: rate,
      intervals: [
        makeEtInterval('mon', '2026-07-06', 9, 480),
        makeEtInterval('tue', '2026-07-07', 9, 480),
        makeEtInterval('wed', '2026-07-08', 9, 480),
        makeEtInterval('thu', '2026-07-09', 9, 480),
        makeEtInterval('fri', '2026-07-10', 9, 474), // 7.9h
      ],
    });
    const stmt399 = engine.calculate(tc399, basePolicy);
    expect(stmt399.totalsByCategory['REGULAR']?.minutes).toBe(2394);
    expect(stmt399.totalsByCategory['OVERTIME_WEEKLY']).toBeUndefined();
    expect(stmt399.grossPay.minorUnits).toBe(79800); // 39.9 * $20 = $798.00

    // 40.0h = 2400 minutes -> 0 OT
    const tc400 = Timecard.create({
      id: 'tc-flsa-400',
      employeeId: 'emp-flsa-1',
      hourlyRate: rate,
      intervals: [
        makeEtInterval('mon', '2026-07-06', 9, 480),
        makeEtInterval('tue', '2026-07-07', 9, 480),
        makeEtInterval('wed', '2026-07-08', 9, 480),
        makeEtInterval('thu', '2026-07-09', 9, 480),
        makeEtInterval('fri', '2026-07-10', 9, 480),
      ],
    });
    const stmt400 = engine.calculate(tc400, basePolicy);
    expect(stmt400.totalsByCategory['REGULAR']?.minutes).toBe(2400);
    expect(stmt400.totalsByCategory['OVERTIME_WEEKLY']).toBeUndefined();
    expect(stmt400.grossPay.minorUnits).toBe(80000); // 40 * $20 = $800.00

    // 42.5h = 2550 minutes -> 40h regular + 2.5h (150m) weekly OT @ 1.5x
    const tc425 = Timecard.create({
      id: 'tc-flsa-425',
      employeeId: 'emp-flsa-1',
      hourlyRate: rate,
      intervals: [
        makeEtInterval('mon', '2026-07-06', 9, 480),
        makeEtInterval('tue', '2026-07-07', 9, 480),
        makeEtInterval('wed', '2026-07-08', 9, 480),
        makeEtInterval('thu', '2026-07-09', 9, 480),
        makeEtInterval('fri', '2026-07-10', 9, 630), // 10.5h
      ],
    });
    const stmt425 = engine.calculate(tc425, basePolicy);
    expect(stmt425.totalsByCategory['REGULAR']?.minutes).toBe(2400);
    expect(stmt425.totalsByCategory['OVERTIME_WEEKLY']?.minutes).toBe(150);
    // 40*$20 + 2.5*$30 = $800 + $75 = $875.00
    expect(stmt425.grossPay.minorUnits).toBe(87500);
  });

  it('excludes both PTO and unworked holiday hours from FLSA weekly OT hours by default', () => {
    const policy = createPolicyRuleSet({
      jurisdiction: US_FLSA_JURISDICTION,
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/New_York' },
      holiday: {
        holidayDates: ['2026-07-06'],
        unworkedHolidayCountsTowardOvertime: false,
        ptoCountsTowardOvertime: false,
      },
    });

    // Mon: 8h UNWORKED_HOLIDAY, Tue: 8h PTO, Wed-Fri: 3 * 12h = 36h WORKED
    // Total paid = 52h, but worked = 36h <= 40h -> 0 OT
    const tc = Timecard.create({
      id: 'tc-flsa-pto-hol',
      employeeId: 'emp-flsa-2',
      hourlyRate: Money.fromMinorUnits(2500, 'USD'), // $25/hr
      intervals: [
        makeEtInterval('mon-hol', '2026-07-06', 9, 480, 'UNWORKED_HOLIDAY'),
        makeEtInterval('tue-pto', '2026-07-07', 9, 480, 'PTO'),
        makeEtInterval('wed', '2026-07-08', 8, 720, 'WORKED'),
        makeEtInterval('thu', '2026-07-09', 8, 720, 'WORKED'),
        makeEtInterval('fri', '2026-07-10', 8, 720, 'WORKED'),
      ],
    });

    const stmt = engine.calculate(tc, policy);
    expect(stmt.totalWorkedMinutes).toBe(2160); // 36h
    expect(stmt.totalUnworkedHolidayMinutes).toBe(480); // 8h
    expect(stmt.totalPtoMinutes).toBe(480); // 8h
    expect(stmt.totalsByCategory['HOLIDAY_UNWORKED']?.minutes).toBe(480);
    expect(stmt.totalsByCategory['PTO']?.minutes).toBe(480);
    expect(stmt.totalsByCategory['REGULAR']?.minutes).toBe(2160);
    expect(stmt.totalsByCategory['OVERTIME_WEEKLY']).toBeUndefined();
    // 52h * $25 = $1300.00
    expect(stmt.grossPay.minorUnits).toBe(130000);
  });

  it('supports configurable state/local override hooks on top of US-FLSA baseline', () => {
    const localOverridePolicy = createPolicyRuleSet({
      jurisdiction: US_FLSA_JURISDICTION,
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/New_York' },
      overrides: {
        overrideId: 'LOCAL_CBA_DAILY_10H_WEEKLY_35H',
        dailyOvertimeTiers: [
          {
            afterMinutes: 600, // >10h/day
            multiplier: '1.5',
            category: 'OVERTIME_DAILY',
            ruleId: 'LOCAL_DAILY_OT_10H',
          },
        ],
        weeklyOvertimeThresholdMinutes: 2100, // 35h/week
        weeklyOvertimeRuleId: 'LOCAL_WEEKLY_OT_35H',
      },
    });

    // Mon: 11h (10h reg + 1h daily OT), Tue-Thu: 3*9h = 27h reg -> total reg 37h -> 35h reg + 2h weekly OT
    const tc = Timecard.create({
      id: 'tc-flsa-override',
      employeeId: 'emp-flsa-3',
      hourlyRate: Money.fromMinorUnits(2000, 'USD'),
      intervals: [
        makeEtInterval('mon', '2026-07-06', 8, 660), // 11h
        makeEtInterval('tue', '2026-07-07', 8, 540), // 9h
        makeEtInterval('wed', '2026-07-08', 8, 540), // 9h
        makeEtInterval('thu', '2026-07-09', 8, 540), // 9h
      ],
    });

    const stmt = engine.calculate(tc, localOverridePolicy);
    expect(stmt.totalsByCategory['REGULAR']?.minutes).toBe(2100); // 35h
    expect(stmt.totalsByCategory['OVERTIME_DAILY']?.minutes).toBe(60); // 1h
    expect(stmt.totalsByCategory['OVERTIME_WEEKLY']?.minutes).toBe(120); // 2h
    // 35*20 + 3*30 = 700 + 90 = $790.00
    expect(stmt.grossPay.minorUnits).toBe(79000);
  });
});
