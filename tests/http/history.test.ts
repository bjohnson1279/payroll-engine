import { Redis } from 'ioredis';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { MemoryPayrunHistory, type PayrunHistory } from '../../src/index.js';
import { createApiKey, parseApiKeys } from '../../src/infrastructure/http/apiKeys.js';
import { buildServer } from '../../src/infrastructure/http/server.js';
import { bonus, week } from '../payruns.js';
import { TEST_REDIS_URL } from '../services.js';

const acme = createApiKey('acme');
const globex = createApiKey('globex');
const auth = parseApiKeys(`${acme.entry},${globex.entry}`);
const W1 = '2026-06-01';
const W2 = '2026-06-08';

const apps: FastifyInstance[] = [];
const connections: Redis[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  for (const redis of connections.splice(0)) redis.disconnect();
});

async function start(options: { history?: PayrunHistory; redis?: Redis; rateLimitPerMinute?: number }) {
  const app = await buildServer({ auth, ...options });
  apps.push(app);
  return (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object, key = acme.key) =>
    app.inject({ method, url: `/api/v1${url}`, payload, headers: { authorization: `Bearer ${key}` } });
}

describe('API with saved pay runs', () => {
  it('saves what it calculates, per client, and uses it for a later bonus', async () => {
    const call = await start({ history: new MemoryPayrunHistory() });
    const withBonus = week(W2, 8, bonus(W2, 10000, [W1]));
    expect((await call('POST', '/payruns/preview', week(W1, 10))).statusCode).toBe(200);
    expect((await call('POST', '/payruns/calculate', withBonus)).statusCode).toBe(422);

    expect((await call('POST', '/payruns/calculate', week(W1, 10))).statusCode).toBe(200);
    expect((await call('POST', '/payruns/calculate', withBonus, globex.key)).statusCode).toBe(422);
    const res = await call('POST', '/payruns/calculate', withBonus);
    expect(res.statusCode).toBe(200);
    expect(res.json().loadedPriorWorkweeks).toHaveLength(1);
  });

  it('saves batch items in order and reports conflicts per item', async () => {
    const call = await start({ history: new MemoryPayrunHistory() });
    const items = [
      week(W1, 10),
      week(W2, 8, bonus(W2, 10000, [W1])),
      week(W1, 9),
    ];
    const { results } = (await call('POST', '/payruns/batch', { items })).json();
    expect(results.map((r: { status: string }) => r.status)).toEqual(['ok', 'ok', 'error']);
    expect(results[2].error.code).toBe('PAYRUN_CONFLICT');
  });

  it('answers 409 for a conflict and lets the later pay run be deleted', async () => {
    const call = await start({ history: new MemoryPayrunHistory() });
    await call('POST', '/payruns/calculate', week(W1, 10));
    await call('POST', '/payruns/calculate', week(W2, 8, bonus(W2, 10000, [W1])));
    const conflict = await call('POST', '/payruns/calculate', week(W1, 9));
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toMatchObject({ status: 409, title: 'Conflict With Saved Payruns' });

    const url = `/employees/emp-1/payruns/tc-emp-1-${W2}`;
    expect((await call('DELETE', url, undefined, globex.key)).statusCode).toBe(404);
    expect((await call('DELETE', url)).statusCode).toBe(204);
    expect((await call('DELETE', url)).json()).toMatchObject({ status: 404, title: 'Not Found' });
    expect((await call('POST', '/payruns/calculate', week(W1, 9))).statusCode).toBe(200);
  });

  it('fails the whole batch, without details, when the history cannot be reached', async () => {
    const down = () => Promise.reject(new Error('connect ECONNREFUSED db.internal'));
    const call = await start({ history: { find: down, findByWorkweeks: down, update: down } });
    const res = await call('POST', '/payruns/batch', { items: [week(W1, 8)] });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain('db.internal');
  });

  it('has nothing to delete without a history', async () => {
    const call = await start({});
    expect((await call('DELETE', `/employees/emp-1/payruns/tc-emp-1-${W1}`)).statusCode).toBe(404);
    const res = await call('POST', '/payruns/calculate', week(W1, 8));
    expect(res.json()).not.toHaveProperty('loadedPriorWorkweeks');
  });
});

describe('Rate limit in Redis', () => {
  it.skipIf(!TEST_REDIS_URL)('is shared between servers', async () => {
    const connect = () => {
      const redis = new Redis(TEST_REDIS_URL!);
      connections.push(redis);
      return redis;
    };
    const cleaner = connect();
    const keys = await cleaner.keys('payroll-engine:rate-limit:*');
    if (keys.length > 0) await cleaner.del(keys);

    const first = await start({ redis: connect(), rateLimitPerMinute: 2 });
    const second = await start({ redis: connect(), rateLimitPerMinute: 2 });
    expect((await first('GET', '/rules')).statusCode).toBe(200);
    expect((await second('GET', '/rules')).statusCode).toBe(200);
    expect((await first('GET', '/rules')).statusCode).toBe(429);
    expect((await second('GET', '/rules', undefined, globex.key)).statusCode).toBe(200);
  });

  it('lets requests through while Redis is unreachable', async () => {
    const redis = new Redis({ port: 1, maxRetriesPerRequest: 0, commandTimeout: 100 });
    redis.on('error', () => undefined);
    connections.push(redis);
    const call = await start({ redis, rateLimitPerMinute: 1 });
    expect((await call('GET', '/rules')).statusCode).toBe(200);
    expect((await call('GET', '/rules')).statusCode).toBe(200);
  });
});
