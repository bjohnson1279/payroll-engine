import { describe, expect, it } from 'vitest';
import {
  CA_4X10_ALTERNATIVE_WORKWEEK,
  createPolicyRuleSet,
  Money,
  PayrollEngine,
  Timecard,
  US_CA_JURISDICTION,
  US_FLSA_JURISDICTION,
  US_NV_JURISDICTION,
  withAlternativeWorkweek,
  WorkInterval,
} from '../../src/domain/index.js';

describe('Retroactive Punch Edit Diffs & Golden-Fixture Ledger Verification', () => {
  const engine = new PayrollEngine();

  it('produces a deterministic PayStatementDiff when a retroactive punch edit extends a CA shift from 8h to 13h', () => {
    const policy = createPolicyRuleSet({
      jurisdiction: US_CA_JURISDICTION,
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/Los_Angeles' },
    });

    const beforeTc = Timecard.create({
      id: 'tc-retro-1',
      employeeId: 'emp-retro-1',
      hourlyRate: Money.fromMinorUnits(2000, 'USD'),
      intervals: [
        WorkInterval.create({
          id: 'mon',
          startUtc: '2026-07-06T15:00:00Z',
          endUtc: '2026-07-06T23:00:00Z', // 8h
          timezone: 'America/Los_Angeles',
          kind: 'WORKED',
        }),
      ],
    });

    const afterTc = Timecard.create({
      id: 'tc-retro-1',
      employeeId: 'emp-retro-1',
      hourlyRate: Money.fromMinorUnits(2000, 'USD'),
      intervals: [
        WorkInterval.create({
          id: 'mon',
          startUtc: '2026-07-06T15:00:00Z',
          endUtc: '2026-07-07T04:00:00Z', // 13h (8h reg + 4h OT + 1h DT)
          timezone: 'America/Los_Angeles',
          kind: 'WORKED',
        }),
      ],
    });

    const beforeStmt = engine.calculate(beforeTc, policy);
    const afterStmt = engine.calculate(afterTc, policy);

    const diff1 = engine.diff(beforeStmt, afterStmt);
    const diff2 = engine.diff(beforeStmt, afterStmt);

    expect(JSON.stringify(diff1)).toBe(JSON.stringify(diff2));
    expect(diff1.hasChanges).toBe(true);
    expect(diff1.workedMinutesDelta).toBe(300); // +5h
    // +4h @ $30 ($120) + 1h @ $40 ($40) = +$160.00 (16000 minor)
    expect(diff1.grossPayDeltaMinor).toBe(16000);
    expect(diff1.addedLines).toHaveLength(2);
    expect(diff1.removedLines).toHaveLength(0);
    expect(diff1.categoryDeltas).toEqual([
      {
        category: 'DOUBLE_TIME_DAILY',
        beforeMinutes: 0,
        afterMinutes: 60,
        deltaMinutes: 60,
        beforeAmountMinor: 0,
        afterAmountMinor: 4000,
        deltaAmountMinor: 4000,
      },
      {
        category: 'OVERTIME_DAILY',
        beforeMinutes: 0,
        afterMinutes: 240,
        deltaMinutes: 240,
        beforeAmountMinor: 0,
        afterAmountMinor: 12000,
        deltaAmountMinor: 12000,
      },
    ]);

    // Diffing identical statements reports no changes
    const noOpDiff = engine.diff(afterStmt, afterStmt);
    expect(noOpDiff.hasChanges).toBe(false);
    expect(noOpDiff.grossPayDeltaMinor).toBe(0);
    expect(noOpDiff.categoryDeltas).toHaveLength(0);
    expect(noOpDiff.policyDecisionDiff).toHaveLength(0);
  });

  it('populates policyDecisionDiff when comparing statements under different policies or jurisdictions', () => {
    const tc = Timecard.create({
      id: 'tc-policy-diff',
      employeeId: 'emp-pd-1',
      hourlyRate: Money.fromMinorUnits(1600, 'USD'),
      intervals: [
        WorkInterval.create({
          id: 'mon',
          startUtc: '2026-07-06T15:00:00Z',
          endUtc: '2026-07-07T01:00:00Z', // 10h
          timezone: 'America/Los_Angeles',
          kind: 'WORKED',
        }),
      ],
    });

    const caStandard = createPolicyRuleSet({
      jurisdiction: US_CA_JURISDICTION,
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/Los_Angeles' },
    });
    const caAlt = createPolicyRuleSet({
      jurisdiction: withAlternativeWorkweek(US_CA_JURISDICTION, CA_4X10_ALTERNATIVE_WORKWEEK),
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/Los_Angeles' },
    });
    const nvPolicy = createPolicyRuleSet({
      jurisdiction: US_NV_JURISDICTION,
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/Los_Angeles' },
    });

    const stmtCa = engine.calculate(tc, caStandard);
    const stmtCaAlt = engine.calculate(tc, caAlt);
    const stmtNv = engine.calculate(tc, nvPolicy);

    // Same policy -> empty policyDecisionDiff
    expect(engine.diff(stmtCa, stmtCa).policyDecisionDiff).toEqual([]);

    // CA standard -> CA 4/10 -> ADDED CA_ALT_WORKWEEK_4X10 decision
    const altDiff = engine.diff(stmtCa, stmtCaAlt);
    expect(altDiff.policyDecisionDiff).toHaveLength(1);
    expect(altDiff.policyDecisionDiff[0]?.change).toBe('ADDED');
    expect(altDiff.policyDecisionDiff[0]?.ruleId).toBe('CA_ALT_WORKWEEK_4X10');

    // CA 4/10 -> NV -> REMOVED CA_ALT_WORKWEEK_4X10, ADDED NV_WAGE_THRESHOLD_1_5X_MIN_WAGE
    const jurisDiff = engine.diff(stmtCaAlt, stmtNv);
    expect(jurisDiff.policyDecisionDiff).toHaveLength(2);
    expect(
      jurisDiff.policyDecisionDiff.some(
        (d) => d.change === 'REMOVED' && d.ruleId === 'CA_ALT_WORKWEEK_4X10',
      ),
    ).toBe(true);
    expect(
      jurisDiff.policyDecisionDiff.some(
        (d) => d.change === 'ADDED' && d.ruleId === 'NV_WAGE_THRESHOLD_1_5X_MIN_WAGE',
      ),
    ).toBe(true);
  });

  it('golden fixture: emits itemized PayLedger and full AuditEntry metadata for FLSA holiday credit offset', () => {
    const policy = createPolicyRuleSet({
      jurisdiction: US_FLSA_JURISDICTION,
      workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/New_York' },
      holiday: {
        holidayDates: ['2026-07-06'],
        workedHolidayMultiplier: '2.0',
        creditMode: 'OFFSET_WEEKLY_OT',
      },
    });

    const tc = Timecard.create({
      id: 'tc-golden-holiday-2x',
      employeeId: 'emp-golden-1',
      hourlyRate: Money.fromMinorUnits(2500, 'USD'), // $25/hr
      intervals: [
        WorkInterval.create({
          id: 'mon-hol',
          startUtc: '2026-07-06T13:00:00Z',
          endUtc: '2026-07-06T21:00:00Z', // 8h worked holiday @ 2.0x = $400 (extra premium $200)
          timezone: 'America/New_York',
          kind: 'WORKED',
        }),
        WorkInterval.create({
          id: 'tue',
          startUtc: '2026-07-07T13:00:00Z',
          endUtc: '2026-07-07T23:00:00Z', // 10h
          timezone: 'America/New_York',
          kind: 'WORKED',
        }),
        WorkInterval.create({
          id: 'wed',
          startUtc: '2026-07-08T13:00:00Z',
          endUtc: '2026-07-08T23:00:00Z', // 10h
          timezone: 'America/New_York',
          kind: 'WORKED',
        }),
        WorkInterval.create({
          id: 'thu',
          startUtc: '2026-07-09T13:00:00Z',
          endUtc: '2026-07-09T23:00:00Z', // 10h
          timezone: 'America/New_York',
          kind: 'WORKED',
        }),
        WorkInterval.create({
          id: 'fri',
          startUtc: '2026-07-10T13:00:00Z',
          endUtc: '2026-07-10T21:00:00Z', // 8h (2h reg + 6h weekly OT @ 1.5x; weekly OT extra = 6 * $12.50 = $75)
          timezone: 'America/New_York',
          kind: 'WORKED',
        }),
      ],
    });

    const stmt = engine.calculate(tc, policy);

    // Golden expectations:
    // Total worked = 46h: 8h HOLIDAY_WORKED @ 2.0x ($400), 32h REGULAR @ 1.0x ($800), 6h OVERTIME_WEEKLY @ 1.5x ($225)
    // Holiday extra premium = $200, Weekly OT extra premium = $75 -> Credit offset capped at -$75.00 (-7500)
    // Net gross = 400 + 800 + 225 - 75 = $1350.00 (135000 minor)
    expect(stmt.grossPay.minorUnits).toBe(135000);
    expect(stmt.ledger.totalAmountMinor).toBe(135000);
    expect(stmt.ledger.totalCreditsAppliedMinor).toBe(-7500);
    expect(stmt.ledger.entries).toHaveLength(stmt.lines.length);

    const creditAudit = stmt.auditTrail.find((a) => a.category === 'HOLIDAY_CREDIT_OFFSET');
    expect(creditAudit).toBeDefined();
    expect(creditAudit?.ruleId).toBe('FLSA_7E6_7H_HOLIDAY_CREDIT_OFFSET');
    expect(creditAudit?.creditAppliedMinor).toBe(-7500);
    expect(creditAudit?.hours).toBe('6');
    expect(creditAudit?.multiplier).toBe('2.0');
  });
});
