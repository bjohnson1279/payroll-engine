import type { APIGatewayProxyEventV2, Context } from 'aws-lambda';
import pg from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiKey } from '../../src/infrastructure/http/apiKeys.js';
import { migratePayrunHistory } from '../../src/infrastructure/postgres/index.js';
import { bonus, week } from '../payruns.js';
import { TEST_DATABASE_URL } from '../services.js';

const acme = createApiKey('lambda-test');

function event(method: string, path: string, body?: object): APIGatewayProxyEventV2 {
  return {
    version: '2.0',
    routeKey: '$default',
    rawPath: path,
    rawQueryString: '',
    headers: { authorization: `Bearer ${acme.key}`, 'content-type': 'application/json' },
    requestContext: {
      requestId: 'request-1',
      stage: '$default',
      http: { method, path, protocol: 'HTTP/1.1', sourceIp: '203.0.113.7', userAgent: 'test' },
    },
    body: body && JSON.stringify(body),
    isBase64Encoded: false,
  } as unknown as APIGatewayProxyEventV2;
}

/** A fresh Lambda instance: the module keeps the app between calls. */
async function coldStart(env: Record<string, string>) {
  for (const name of ['API_KEYS', 'API_AUTH', 'DATABASE_URL', 'REDIS_URL']) vi.stubEnv(name, env[name]);
  vi.resetModules();
  const { handler } = await import('../../src/infrastructure/lambda.js');
  return (method: string, path: string, body?: object) =>
    handler(event(method, path, body), {} as Context);
}

afterEach(() => vi.unstubAllEnvs());

describe('Lambda handler', () => {
  it('answers API Gateway events', async () => {
    const invoke = await coldStart({ API_KEYS: acme.entry });
    const res = await invoke('POST', '/api/v1/payruns/calculate', week('2026-06-01', 8));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!).grossPay.minorUnits).toBe(80000);
    expect((await invoke('GET', '/docs/')).statusCode).toBe(200);
  });

  it('does not serve requests without API keys configured', async () => {
    const invoke = await coldStart({});
    await expect(invoke('GET', '/api/v1/health')).rejects.toThrow(/API_KEYS/);
    vi.stubEnv('API_KEYS', acme.entry);
    expect((await invoke('GET', '/api/v1/health')).statusCode).toBe(200);
  });

  it.skipIf(!TEST_DATABASE_URL)('shares saved pay runs between instances', async () => {
    const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
    await migratePayrunHistory(pool);
    await pool.end();

    const env = { API_KEYS: acme.entry, DATABASE_URL: TEST_DATABASE_URL! };
    const employeeId = `emp-${Date.now()}`;
    const first = await coldStart(env);
    const saved = await first('POST', '/api/v1/payruns/calculate', {
      ...week('2026-06-01', 10),
      employeeId,
    });
    expect(saved.statusCode).toBe(200);
    const second = await coldStart(env);
    const paid = await second('POST', '/api/v1/payruns/calculate', {
      ...week('2026-06-08', 8, bonus('2026-06-08', 10000, ['2026-06-01'])),
      employeeId,
    });
    expect(JSON.parse(paid.body!).loadedPriorWorkweeks).toHaveLength(1);
  });
});
