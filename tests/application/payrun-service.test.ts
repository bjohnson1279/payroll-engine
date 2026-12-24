import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  CalculatePayrunUseCase,
  DomainValidationError,
  MemoryPayrunHistory,
  PayrunConflictError,
  PayrunService,
  type PayrunHistory,
} from '../../src/index.js';
import { migratePayrunHistory, PostgresPayrunHistory } from '../../src/infrastructure/postgres/index.js';
import { bonus, days, week } from '../payruns.js';
import { TEST_DATABASE_URL } from '../services.js';

const W1 = '2026-06-01';
const W2 = '2026-06-08';
const W3 = '2026-06-15';
const engine = new CalculatePayrunUseCase();

describe('MemoryPayrunHistory', () => {
  savesPayruns(() => new MemoryPayrunHistory());
});

describe.skipIf(!TEST_DATABASE_URL)('PostgresPayrunHistory', () => {
  let pool: pg.Pool;
  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
    // From two places at once, as two deployments might.
    await Promise.all([migratePayrunHistory(pool), migratePayrunHistory(pool)]);
    expect(await migratePayrunHistory(pool)).toBe(0);
  });
  beforeEach(() => pool.query("DELETE FROM payroll_engine.payruns WHERE tenant = 'acme'"));
  afterAll(() => pool.end());

  savesPayruns(() => new PostgresPayrunHistory(pool));

  it('leaves no connection checked out after a rejected pay run', async () => {
    const service = new PayrunService({ history: new PostgresPayrunHistory(pool) });
    await expect(service.calculate('acme', week(W1, 8, { jurisdictionCode: 'XX' }))).rejects.toThrow();
    expect(pool.idleCount).toBe(pool.totalCount);
  });
});

function savesPayruns(createHistory: () => PayrunHistory): void {
  let service: PayrunService;
  beforeEach(() => {
    service = new PayrunService({ history: createHistory() });
  });
  const calculate = (input: Parameters<PayrunService['calculate']>[1]) => service.calculate('acme', input);

  it('fills in the prior workweeks of a bonus, as if the caller had sent them', async () => {
    const first = await calculate(week(W1, 9));
    const second = await calculate(week(W2, 10));
    const input = week(W3, 8, bonus(W3, 30000, [W1, W2, W3]));
    const paid = await calculate(input);

    const priorWorkweeks = [...first.workweekHours, ...second.workweekHours];
    expect(paid.loadedPriorWorkweeks).toEqual(priorWorkweeks);
    expect({ ...paid, loadedPriorWorkweeks: undefined }).toEqual({
      ...engine.execute({ ...input, priorWorkweeks }),
      loadedPriorWorkweeks: undefined,
    });
    // $100 per week: $100/45h x 0.5 x 5h, and $100/50h x 0.5 x 10h.
    expect(paid.totalsByCategory['BONUS_OVERTIME_TRUE_UP']?.amountMinor).toBe(556 + 1000);
  });

  it('fills in the prior workweeks of a commission', async () => {
    await calculate(week(W1, 10));
    const paid = await calculate(
      week(W2, 8, {
        additionalEarnings: [
          { id: 'c', type: 'COMMISSION', amountMinor: 5000, paidOn: W2, earnedWorkweekKeys: [W1] },
        ],
      }),
    );
    expect(paid.loadedPriorWorkweeks).toHaveLength(1);
    expect(paid.totalsByCategory['EARNINGS_OVERTIME_TRUE_UP']?.amountMinor).toBe(500);
  });

  it('starts a second bonus from what the first one left', async () => {
    await calculate(week(W1, 10));
    const first = await calculate(week(W2, 8, bonus(W2, 10000, [W1])));
    const second = await calculate(week(W3, 8, bonus(W3, 10000, [W1])));
    expect(first.revisedPriorWorkweeks).toHaveLength(1);
    expect(second.loadedPriorWorkweeks).toEqual(first.revisedPriorWorkweeks);
  });

  it('gives the same result when a pay run is repeated, also after later ones', async () => {
    await calculate(week(W1, 10));
    const input = week(W2, 8, bonus(W2, 10000, [W1]));
    const first = await calculate(input);
    expect(await calculate(input)).toEqual(first);
    await calculate(week(W3, 8, bonus(W3, 10000, [W1])));
    expect(await calculate(input)).toEqual(first);
    expect(await service.preview('acme', input)).toEqual(first);
  });

  it('previews with saved weeks but saves nothing', async () => {
    await service.preview('acme', week(W1, 10));
    const input = week(W2, 8, bonus(W2, 10000, [W1]));
    await expect(service.preview('acme', input)).rejects.toThrow(/Supply that week in priorWorkweeks/);
    await calculate(week(W1, 10));
    expect((await service.preview('acme', input)).loadedPriorWorkweeks).toHaveLength(1);
  });

  it('compares two versions of a pay run using saved weeks', async () => {
    await calculate(week(W1, 10));
    const diff = await service.diff(
      'acme',
      week(W2, 8, bonus(W2, 10000, [W1])),
      week(W2, 8, bonus(W2, 20000, [W1])),
    );
    expect(diff.grossPayDeltaMinor).toBe(10000 + 1000);
  });

  it('prefers a prior workweek the caller gives over the saved one', async () => {
    await calculate(week(W1, 8));
    const priorWorkweeks = [
      { workweekKey: W1, workedMinutes: 3000, overtime: [{ multiplier: '1.5', minutes: 600 }] },
    ];
    const paid = await calculate(week(W2, 8, { ...bonus(W2, 10000, [W1]), priorWorkweeks }));
    expect(paid.loadedPriorWorkweeks).toEqual([]);
    expect(paid.totalsByCategory['BONUS_OVERTIME_TRUE_UP']?.amountMinor).toBe(1000);
  });

  it('keeps tenants and employees apart', async () => {
    await calculate(week(W1, 10));
    const input = week(W2, 8, bonus(W2, 10000, [W1]));
    await expect(service.calculate('globex', input)).rejects.toThrow(DomainValidationError);
    await expect(calculate({ ...input, employeeId: 'emp-2' })).rejects.toThrow(DomainValidationError);
    expect(await service.remove('globex', 'emp-1', `tc-emp-1-${W1}`)).toBe(false);
  });

  it('replaces a pay run that is corrected before anything is built on it', async () => {
    await calculate(week(W1, 8));
    await calculate(week(W1, 10));
    const paid = await calculate(week(W2, 8, bonus(W2, 10000, [W1])));
    expect(paid.loadedPriorWorkweeks?.[0]?.workedMinutes).toBe(3000);
  });

  it('refuses to change or delete a pay run that a later one was built on', async () => {
    await calculate(week(W1, 10));
    await calculate(week(W2, 8, bonus(W2, 10000, [W1])));
    await calculate(week(W3, 8, bonus(W3, 10000, [W1])));
    const built = `"tc-emp-1-${W3}", "tc-emp-1-${W2}"`;
    await expect(calculate(week(W1, 9))).rejects.toThrow(built);
    await expect(service.remove('acme', 'emp-1', `tc-emp-1-${W1}`)).rejects.toThrow(PayrunConflictError);

    expect(await service.remove('acme', 'emp-1', `tc-emp-1-${W3}`)).toBe(true);
    expect(await service.remove('acme', 'emp-1', `tc-emp-1-${W2}`)).toBe(true);
    await calculate(week(W1, 9));
    const redone = await calculate(week(W2, 8, bonus(W2, 10000, [W1])));
    expect(redone.loadedPriorWorkweeks?.[0]?.workedMinutes).toBe(2700);
  });

  it('uses the later pay period for a workweek split over two', async () => {
    const first = days(W1, [0, 1, 2], 10);
    const last = days(W1, [3, 4], 10);
    await calculate(
      week(W1, 0, { payPeriod: { startDate: '2026-05-28', endDate: '2026-06-03' }, entries: first }),
    );
    const second = week(W1, 0, {
      payPeriod: { startDate: '2026-06-04', endDate: '2026-06-10' },
      entries: last,
    });
    await expect(calculate(second)).rejects.toThrow(/priorPeriodEntries/);
    await calculate({ ...second, priorPeriodEntries: first });
    const paid = await calculate(
      week('2026-06-15', 8, { ...bonus('2026-06-15', 10000, [W1]) }),
    );
    expect(paid.loadedPriorWorkweeks?.[0]?.workedMinutes).toBe(3000);
  });

  it('pays a bonus-only run for the pay period that was just saved', async () => {
    await calculate(week(W1, 10));
    const paid = await calculate(
      week(W1, 0, { timecardId: 'bonus-run', entries: [], ...bonus(W1, 10000, [W1]) }),
    );
    expect(paid.grossPay.minorUnits).toBe(11000);
  });

  it('refuses a second timecard for hours already saved', async () => {
    await calculate(week(W1, 8));
    await expect(calculate(week(W1, 10, { timecardId: 'other' }))).rejects.toThrow(PayrunConflictError);
  });

  it('refuses one timecardId for two pay periods', async () => {
    await calculate(week(W1, 8, { timecardId: 'tc' }));
    await expect(calculate(week(W2, 8, { timecardId: 'tc' }))).rejects.toThrow(/its own timecardId/);
  });

  it('refuses a saved week in another currency', async () => {
    await calculate(week(W1, 10));
    await expect(
      calculate(week(W2, 8, { ...bonus(W2, 10000, [W1]), currency: 'CAD' })),
    ).rejects.toThrow(/USD/);
  });

  it('handles simultaneous pay runs of one employee one after the other', async () => {
    const results = await Promise.allSettled(
      ['a', 'b', 'c', 'd'].map((timecardId) => calculate(week(W1, 8, { timecardId }))),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });
}

describe('PayrunService without a history', () => {
  it('only calculates', async () => {
    const service = new PayrunService();
    const input = week(W1, 10);
    expect(await service.calculate('acme', input)).toEqual(engine.execute(input));
    expect(await service.remove('acme', 'emp-1', `tc-emp-1-${W1}`)).toBe(false);
    await expect(service.calculate('acme', week(W2, 8, bonus(W2, 10000, [W1])))).rejects.toThrow(
      /priorWorkweeks/,
    );
  });
});
