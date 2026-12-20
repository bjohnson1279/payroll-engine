import { describe, expect, it } from 'vitest';
import {
  createPolicyConfig,
  Money,
  PayrollEngine,
  Timecard,
  US_CA_JURISDICTION,
  WorkInterval,
} from '../../src/domain/index.js';

describe('Determinism, Idempotency & Audit Trail Completeness', () => {
  const engine = new PayrollEngine();
  const policy = createPolicyConfig({
    jurisdiction: US_CA_JURISDICTION,
    workweek: { startDayOfWeek: 1, startHourLocal: 0, timezone: 'America/Los_Angeles' },
  });

  it('produces byte-for-byte identical PayStatements across repeated runs and shuffled interval order', () => {
    const shiftA = WorkInterval.create({
      id: 's1',
      startUtc: '2026-07-06T15:00:00Z',
      endUtc: '2026-07-07T02:00:00Z', // 11h
      timezone: 'America/Los_Angeles',
      kind: 'WORKED',
    });
    const shiftB = WorkInterval.create({
      id: 's2',
      startUtc: '2026-07-07T15:00:00Z',
      endUtc: '2026-07-08T04:00:00Z', // 13h
      timezone: 'America/Los_Angeles',
      kind: 'WORKED',
    });

    const tc1 = Timecard.create({
      id: 'tc-idem-1',
      employeeId: 'emp-idem',
      hourlyRate: Money.fromMinorUnits(2345, 'USD'),
      intervals: [shiftA, shiftB],
    });
    const tc2 = Timecard.create({
      id: 'tc-idem-1',
      employeeId: 'emp-idem',
      hourlyRate: Money.fromMinorUnits(2345, 'USD'),
      intervals: [shiftB, shiftA], // reversed input order
    });

    const run1 = engine.calculate(tc1, policy);
    const run2 = engine.calculate(tc1, policy);
    const run3 = engine.calculate(tc2, policy);

    expect(JSON.stringify(run1)).toBe(JSON.stringify(run2));
    expect(JSON.stringify(run1)).toBe(JSON.stringify(run3));
  });

  it('records at least one AuditEntry explaining every PayLine', () => {
    const tc = Timecard.create({
      id: 'tc-audit-1',
      employeeId: 'emp-audit',
      hourlyRate: Money.fromMinorUnits(2500, 'USD'),
      intervals: [
        WorkInterval.create({
          id: 's1',
          startUtc: '2026-07-06T15:00:00Z',
          endUtc: '2026-07-07T04:00:00Z', // 13h -> REG, OT, DT
          timezone: 'America/Los_Angeles',
          kind: 'WORKED',
        }),
      ],
    });

    const stmt = engine.calculate(tc, policy);
    expect(stmt.lines.length).toBeGreaterThanOrEqual(3);
    for (const line of stmt.lines) {
      const trace = stmt.auditTrail.find((entry) => entry.payLineId === line.id);
      expect(trace).toBeDefined();
      expect(trace?.explanation.length).toBeGreaterThan(0);
      expect(trace?.ruleId).toBe(line.ruleId);
    }
  });
});
