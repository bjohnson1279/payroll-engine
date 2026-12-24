import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { CalculatePayrunUseCase } from '../../src/application/CalculatePayrunUseCase.js';
import { loadFixtureFile, loadFixturesFromDirectory } from '../../src/infrastructure/FixtureLoader.js';
import { runCli } from '../../src/infrastructure/cli.js';
import { buildServer } from '../../src/infrastructure/http/server.js';

const FIXTURES_DIR = path.resolve(process.cwd(), 'fixtures');

describe('Golden JSON Fixtures, FixtureLoader, CLI Runner & Preview Endpoint', () => {
  const useCase = new CalculatePayrunUseCase();
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildServer({ auth: 'off', logger: false });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('loads and verifies all golden fixtures deterministically via FixtureLoader', () => {
    const fixtures = loadFixturesFromDirectory(FIXTURES_DIR);
    expect(fixtures.length).toBeGreaterThanOrEqual(3);

    for (const fixture of fixtures) {
      const run1 = useCase.execute(fixture.input);
      const run2 = useCase.execute(fixture.input);

      // Idempotent recalculation
      expect(JSON.stringify(run1)).toBe(JSON.stringify(run2));

      if (fixture.expected) {
        expect(run1.grossPay.minorUnits).toBe(fixture.expected.grossPayMinor);
        expect(run1.totalWorkedMinutes).toBe(fixture.expected.totalWorkedMinutes);
        expect(run1.totalUnworkedHolidayMinutes).toBe(
          fixture.expected.totalUnworkedHolidayMinutes,
        );

        for (const [cat, expectedTotal] of Object.entries(fixture.expected.totalsByCategory)) {
          expect(run1.totalsByCategory[cat]).toEqual(expectedTotal);
        }

        if (fixture.expected.requiredRuleIds) {
          for (const ruleId of fixture.expected.requiredRuleIds) {
            expect(run1.auditTrail.some((entry) => entry.ruleId === ruleId)).toBe(true);
          }
        }
      }
    }
  });

  it('evaluates golden fixture via POST /api/v1/payruns/preview', async () => {
    const fixture = loadFixtureFile(path.join(FIXTURES_DIR, 'nv-rolling-24h-overlap.json'));

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/payruns/preview',
      payload: fixture.input,
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.grossPay.minorUnits).toBe(fixture.expected?.grossPayMinor);
    expect(body.totalsByCategory['OVERTIME_DAILY']).toEqual({
      minutes: 120,
      amountMinor: 4800,
    });
  });

  it('executes a fixture file via the CLI runner and outputs valid JSON', () => {
    const fixturePath = path.join(FIXTURES_DIR, 'ca-8h-12h-7th-day.json');
    const output = runCli([fixturePath]);
    expect(output.exitCode).toBe(0);

    const parsed = JSON.parse(output.stdout);
    expect(parsed.grossPay.minorUnits).toBe(156000);
    expect(parsed.totalsByCategory['DOUBLE_TIME_7TH_DAY']).toEqual({
      minutes: 120,
      amountMinor: 8000,
    });
  });
});
