import { createHash } from 'node:crypto';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApiKey, parseApiKeys } from '../../src/infrastructure/http/apiKeys.js';
import { loadServerConfig } from '../../src/infrastructure/http/config.js';
import { buildServer, type BuildServerOptions } from '../../src/infrastructure/http/server.js';

const acme = createApiKey('acme');
const globex = createApiKey('globex');
const bearer = (key: string) => ({ authorization: `Bearer ${key}` });

let app: FastifyInstance;
afterEach(async () => {
  await app?.close();
});

async function start(options: Partial<BuildServerOptions> = {}): Promise<void> {
  app = await buildServer({ auth: parseApiKeys(`${acme.entry},${globex.entry}`), ...options });
}

const PAYRUN = {
  employeeId: 'emp-1',
  payPeriod: { startDate: '2026-07-06', endDate: '2026-07-12' },
  timezone: 'America/New_York',
  baseRateMinor: 2000,
  jurisdictionCode: 'US-FLSA',
  entries: [
    { id: 'mon', startUtc: '2026-07-06T13:00:00Z', endUtc: '2026-07-06T21:00:00Z', kind: 'WORKED' },
  ],
};

describe('API key authentication', () => {
  it.each([
    ['GET', '/api/v1/rules'],
    ['HEAD', '/api/v1/rules'],
    ['POST', '/api/v1/payruns/calculate'],
    ['POST', '/api/v1/payruns/preview'],
    ['POST', '/api/v1/payruns/batch'],
    ['POST', '/api/v1/payruns/diff'],
  ] as const)('rejects %s %s without a key', async (method, url) => {
    await start();
    const res = await app.inject({ method, url });
    expect(res.statusCode).toBe(401);
    expect(res.headers['www-authenticate']).toBe('Bearer');
  });

  it('describes the rejection as problem+json', async () => {
    await start();
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/rules',
      headers: { 'x-correlation-id': 'corr-1' },
    });
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.json()).toMatchObject({
      type: 'https://payroll-engine.dev/problems/unauthorized',
      title: 'Unauthorized',
      status: 401,
      correlationId: 'corr-1',
    });
  });

  it.each([
    ['an unknown key', `Bearer ${createApiKey('acme').key}`],
    ['the stored hash', `Bearer ${acme.entry.split(':')[1]}`],
    ['another scheme', `Basic ${acme.key}`],
    ['an empty key', 'Bearer '],
  ])('rejects %s', async (_name, authorization) => {
    await start();
    const res = await app.inject({ url: '/api/v1/rules', headers: { authorization } });
    expect(res.statusCode).toBe(401);
  });

  it('checks the key before the body', async () => {
    await start();
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/payruns/calculate',
      headers: { 'content-type': 'application/json' },
      payload: '{not json',
    });
    expect(res.statusCode).toBe(401);
  });

  it('calculates a pay run for a valid key', async () => {
    await start();
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/payruns/calculate',
      headers: bearer(acme.key),
      payload: PAYRUN,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().grossPay.minorUnits).toBe(16000);
  });

  it('accepts the old and new key of one client while it rotates', async () => {
    const next = createApiKey('acme');
    await start({ auth: parseApiKeys(`${acme.entry},${next.entry}`) });
    for (const key of [acme.key, next.key]) {
      const res = await app.inject({ url: '/api/v1/rules', headers: bearer(key) });
      expect(res.statusCode).toBe(200);
    }
  });

  it('leaves health and the API docs open', async () => {
    await start();
    for (const url of ['/api/v1/health', '/docs/json', '/docs/']) {
      expect((await app.inject({ url })).statusCode).toBe(200);
    }
  });

  it('documents the key on every operation but health', async () => {
    await start();
    const spec = (await app.inject({ url: '/docs/json' })).json();
    expect(spec.components.securitySchemes.apiKey).toMatchObject({ type: 'http', scheme: 'bearer' });
    expect(spec.security).toEqual([{ apiKey: [] }]);
    expect(spec.paths['/api/v1/health'].get.security).toEqual([]);
    const calculate = spec.paths['/api/v1/payruns/calculate'].post;
    expect(calculate.security).toBeUndefined();
    expect(Object.keys(calculate.responses)).toEqual(expect.arrayContaining(['401', '429']));
  });

  it('logs the client on accepted requests and never the key', async () => {
    let log = '';
    const stream = new Writable({
      write(chunk, _encoding, done) {
        log += String(chunk);
        done();
      },
    });
    await start({ logger: { stream } });
    await app.inject({ url: '/api/v1/rules', headers: bearer(acme.key) });
    const rejected = createApiKey('x').key;
    await app.inject({ url: '/api/v1/rules', headers: bearer(rejected) });

    const lines = log.trim().split('\n').map((line) => JSON.parse(line));
    const completed = lines.filter((line) => line.msg === 'request completed');
    expect(completed[0]).toMatchObject({ client: 'acme', res: { statusCode: 200 } });
    expect(lines.find((line) => line.msg === 'authentication failed')).toMatchObject({
      reason: 'unknown key',
    });
    expect(log).not.toContain(acme.key);
    expect(log).not.toContain(rejected);
  });
});

describe('Rate limiting', () => {
  it('rejects a client over its limit with 429 and Retry-After', async () => {
    await start({ rateLimitPerMinute: 2 });
    const call = () => app.inject({ url: '/api/v1/rules', headers: bearer(acme.key) });
    expect((await call()).headers['x-ratelimit-remaining']).toBe('1');
    expect((await call()).statusCode).toBe(200);

    const res = await call();
    expect(res.statusCode).toBe(429);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.json()).toMatchObject({
      type: 'https://payroll-engine.dev/problems/rate-limit-exceeded',
      title: 'Too Many Requests',
      status: 429,
    });
  });

  it('counts all endpoints and all keys of a client together', async () => {
    const next = createApiKey('acme');
    await start({ auth: parseApiKeys(`${acme.entry},${next.entry}`), rateLimitPerMinute: 1 });
    await app.inject({ url: '/api/v1/rules', headers: bearer(acme.key) });
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/payruns/preview',
      headers: bearer(next.key),
      payload: PAYRUN,
    });
    expect(res.statusCode).toBe(429);
  });

  it('gives each client its own limit, untouched by rejected keys', async () => {
    await start({ rateLimitPerMinute: 1 });
    await app.inject({ url: '/api/v1/rules' });
    for (const { key } of [acme, globex]) {
      const res = await app.inject({ url: '/api/v1/rules', headers: bearer(key) });
      expect(res.statusCode).toBe(200);
    }
  });

  it('allows a tenth as many batches, counted apart from other requests', async () => {
    await start({ rateLimitPerMinute: 20 });
    const batch = () =>
      app.inject({
        method: 'POST',
        url: '/api/v1/payruns/batch',
        headers: bearer(acme.key),
        payload: { items: [PAYRUN] },
      });
    expect((await batch()).statusCode).toBe(200);
    expect((await batch()).statusCode).toBe(200);
    expect((await batch()).statusCode).toBe(429);
    const other = await app.inject({ url: '/api/v1/rules', headers: bearer(acme.key) });
    expect(other.statusCode).toBe(200);
  });

  it('does not limit health checks', async () => {
    await start({ rateLimitPerMinute: 1 });
    for (let i = 0; i < 3; i++) {
      expect((await app.inject({ url: '/api/v1/health' })).statusCode).toBe(200);
    }
  });

  it('still limits by address with authentication off', async () => {
    await start({ auth: 'off', rateLimitPerMinute: 1 });
    expect((await app.inject({ url: '/api/v1/rules' })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/v1/rules' })).statusCode).toBe(429);
  });
});

describe('API key configuration', () => {
  it('creates a random key whose entry holds only its hash', () => {
    expect(acme.key).toMatch(/^pk_[\w-]{43}$/);
    expect(acme.entry).toBe(`acme:${createHash('sha256').update(acme.key).digest('hex')}`);
    expect(createApiKey('acme').key).not.toBe(acme.key);
  });

  it.each([
    ['an empty list', ' , '],
    ['a plain key instead of a hash', `acme:${acme.key}`],
    ['a missing name', acme.entry.replace('acme', '')],
    ['one key for two clients', `${acme.entry},${acme.entry.replace('acme', 'globex')}`],
  ])('refuses %s', (_name, value) => {
    expect(() => parseApiKeys(value)).toThrow(/API_KEYS/);
  });

  it('never repeats a rejected entry, which may hold a real key', () => {
    let message = '';
    try {
      parseApiKeys(`acme:${acme.key}`);
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain('entry 1');
    expect(message).not.toContain(acme.key);
  });

  it('refuses to start with neither keys nor API_AUTH=off', () => {
    expect(() => loadServerConfig({})).toThrow(/API_KEYS/);
    expect(() => loadServerConfig({ API_KEYS: '' })).toThrow(/API_KEYS/);
    expect(() => loadServerConfig({ API_AUTH: 'false' })).toThrow(/API_AUTH/);
    expect(() => loadServerConfig({ API_AUTH: 'off', API_KEYS: acme.entry })).toThrow(/API_AUTH/);
    expect(loadServerConfig({ API_AUTH: 'off' }).auth).toBe('off');
    expect(loadServerConfig({ API_KEYS: acme.entry }).auth).not.toBe('off');
  });

  it('reads RATE_LIMIT_PER_MINUTE and refuses anything but a positive integer', () => {
    const base = { API_AUTH: 'off' };
    expect(loadServerConfig(base).rateLimitPerMinute).toBe(120);
    expect(loadServerConfig({ ...base, RATE_LIMIT_PER_MINUTE: '' }).rateLimitPerMinute).toBe(120);
    expect(loadServerConfig({ ...base, RATE_LIMIT_PER_MINUTE: '30' }).rateLimitPerMinute).toBe(30);
    for (const bad of ['0', '-1', '1.5', 'abc']) {
      expect(() => loadServerConfig({ ...base, RATE_LIMIT_PER_MINUTE: bad })).toThrow(
        /RATE_LIMIT_PER_MINUTE/,
      );
    }
  });
});
