import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../../src/infrastructure/http/server.js';
import { week } from '../payruns.js';

describe('Payroll Engine HTTP API (/api/v1)', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildServer({ auth: 'off', logger: false });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /api/v1/health returns engineVersion, ruleVersions, and traceability headers', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/health',
      headers: {
        'x-correlation-id': 'corr-health-123',
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['x-engine-version']).toBe('1.0.0');
    expect(res.headers['x-correlation-id']).toBe('corr-health-123');

    const body = res.json();
    expect(body.status).toBe('ok');
    expect(body.engineVersion).toBe('1.0.0');
    expect(body.ruleVersions['US-FLSA']).toBeDefined();
    expect(body.ruleVersions['US-CA']).toBeDefined();
    expect(body.ruleVersions['US-NV']).toBeDefined();
  });

  it('auto-generates X-Correlation-Id when not provided by caller', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/health',
    });

    expect(res.statusCode).toBe(200);
    expect(typeof res.headers['x-correlation-id']).toBe('string');
    expect(String(res.headers['x-correlation-id']).length).toBeGreaterThan(10);
  });

  it('GET /api/v1/rules lists all supported jurisdiction profiles and thresholds', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/rules',
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    const ids = body.rules.map((r: { id: string }) => r.id);
    expect(ids).toEqual(
      expect.arrayContaining(['US-FLSA', 'US-CA', 'US-NV', 'US-AK', 'US-CO', 'PR']),
    );
  });

  it('exposes OpenAPI 3.1 spec at /docs/json and Swagger UI at /docs', async () => {
    const specRes = await app.inject({ method: 'GET', url: '/docs/json' });
    expect(specRes.statusCode).toBe(200);
    const spec = specRes.json();
    expect(spec.openapi).toMatch(/^3\./);
    expect(spec.paths['/api/v1/health']).toBeDefined();
    expect(spec.paths['/api/v1/rules']).toBeDefined();
    expect(spec.paths['/api/v1/payruns/calculate']).toBeDefined();
    expect(spec.paths['/api/v1/payruns/batch']).toBeDefined();
    expect(spec.paths['/api/v1/payruns/diff']).toBeDefined();

    // Verify /batch OpenAPI spec documents full CalculatePayrunRequestSchema properties on items
    const batchItemProps =
      spec.paths['/api/v1/payruns/batch'].post.requestBody.content['application/json'].schema
        .properties.items.items.properties;
    expect(batchItemProps.employeeId).toBeDefined();
    expect(batchItemProps.payPeriod).toBeDefined();
    expect(batchItemProps.jurisdictionCode).toBeDefined();
    expect(batchItemProps.entries).toBeDefined();

    const uiRes = await app.inject({ method: 'GET', url: '/docs/' });
    expect(uiRes.statusCode).toBe(200);
    expect(uiRes.body).toContain('swagger');
  });

  it('POST /api/v1/payruns/calculate computes CA 14h shift with itemized PayLedger and AuditEntry trail', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/payruns/calculate',
      payload: {
        employeeId: 'emp-ca-1',
        payPeriod: { startDate: '2026-07-06', endDate: '2026-07-12' },
        timezone: 'America/Los_Angeles',
        baseRateMinor: 2000,
        jurisdictionCode: 'US-CA',
        policyOverrides: { overrideId: 'OVERTIME_ONLY', shiftPremiums: { mealPeriod: null } },
        entries: [
          {
            id: 'mon-14h',
            startUtc: '2026-07-06T15:00:00Z',
            endUtc: '2026-07-07T05:00:00Z', // 14h: 8h reg + 4h OT + 2h DT
            kind: 'WORKED',
          },
        ],
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.grossPay.minorUnits).toBe(36000);
    expect(body.totalsByCategory['REGULAR'].minutes).toBe(480);
    expect(body.totalsByCategory['OVERTIME_DAILY'].minutes).toBe(240);
    expect(body.totalsByCategory['DOUBLE_TIME_DAILY'].minutes).toBe(120);
    expect(body.ledger.totalAmountMinor).toBe(36000);
    expect(body.ledger.entries).toHaveLength(3);
    expect(body.auditTrail.length).toBeGreaterThanOrEqual(3);
  });

  it('POST /api/v1/payruns/calculate supports inline policyOverrides (CA 4/10 schedule)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/payruns/calculate',
      payload: {
        employeeId: 'emp-ca-4x10',
        payPeriod: { startDate: '2026-07-06', endDate: '2026-07-12' },
        timezone: 'America/Los_Angeles',
        baseRateDecimal: '20.00',
        jurisdictionCode: 'US-CA',
        policyOverrides: {
          overrideId: 'CA_ALT_WORKWEEK_4X10',
          shiftPremiums: { mealPeriod: null },
          alternativeWorkweek: {
            enabled: true,
            dailyStraightTimeLimitMinutes: 600,
            dailyDoubleTimeThresholdMinutes: 720,
            scheduledWorkdaysPerWeek: 4,
            ruleId: 'CA_ALT_WORKWEEK_4X10',
          },
        },
        entries: [
          {
            id: 'mon-10h',
            startUtc: '2026-07-06T14:00:00Z',
            endUtc: '2026-07-07T00:00:00Z',
            kind: 'WORKED',
          },
        ],
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.totalsByCategory['REGULAR'].minutes).toBe(600);
    expect(body.totalsByCategory['OVERTIME_DAILY']).toBeUndefined();
    expect(body.grossPay.minorUnits).toBe(20000);
  });

  it('POST /api/v1/payruns/calculate returns RFC 7807 400 Problem Details on schema validation failure', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/payruns/calculate',
      payload: {
        employeeId: '',
        payPeriod: { startDate: '07/06/2026', endDate: '2026-07-12' },
        timezone: 'America/Los_Angeles',
        jurisdictionCode: 'US-FLSA',
        entries: [],
      },
    });

    expect(res.statusCode).toBe(400);
    expect(res.headers['content-type']).toContain('application/problem+json');
    const body = res.json();
    expect(body.status).toBe(400);
    expect(body.title).toBe('Request Validation Failed');
    expect(Array.isArray(body.errors)).toBe(true);
    expect(body.errors.length).toBeGreaterThan(0);
    expect(body.correlationId).toBeDefined();
  });

  it('POST /api/v1/payruns/calculate returns RFC 7807 422 Problem Details on domain invariant violation', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/payruns/calculate',
      payload: {
        employeeId: 'emp-overlap',
        payPeriod: { startDate: '2026-07-06', endDate: '2026-07-12' },
        timezone: 'America/Los_Angeles',
        baseRateMinor: 2000,
        jurisdictionCode: 'US-CA',
        entries: [
          {
            id: 'shift-1',
            startUtc: '2026-07-06T15:00:00Z',
            endUtc: '2026-07-06T23:00:00Z',
            kind: 'WORKED',
          },
          {
            id: 'shift-2-overlapping',
            startUtc: '2026-07-06T22:00:00Z',
            endUtc: '2026-07-07T02:00:00Z',
            kind: 'WORKED',
          },
        ],
      },
    });

    expect(res.statusCode).toBe(422);
    expect(res.headers['content-type']).toContain('application/problem+json');
    const body = res.json();
    expect(body.status).toBe(422);
    expect(body.title).toBe('Domain Invariant Violation');
    expect(body.detail).toContain('Overlapping WORKED intervals');
  });

  it('POST /api/v1/payruns/batch isolates per-record validation and domain errors without failing the batch', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/payruns/batch',
      payload: {
        items: [
          {
            // Valid record 0
            employeeId: 'emp-ok-1',
            payPeriod: { startDate: '2026-07-06', endDate: '2026-07-12' },
            timezone: 'America/New_York',
            baseRateMinor: 2000,
            jurisdictionCode: 'US-FLSA',
            entries: [
              {
                id: 'mon',
                startUtc: '2026-07-06T13:00:00Z',
                endUtc: '2026-07-06T21:00:00Z', // 8h = $160
                kind: 'WORKED',
              },
            ],
          },
          {
            // Schema-invalid record 1 (missing base rate)
            employeeId: 'emp-bad-schema',
            payPeriod: { startDate: '2026-07-06', endDate: '2026-07-12' },
            timezone: 'America/New_York',
            jurisdictionCode: 'US-FLSA',
            entries: [],
          },
          {
            // Domain-invalid record 2 (invalid timezone)
            employeeId: 'emp-bad-domain',
            payPeriod: { startDate: '2026-07-06', endDate: '2026-07-12' },
            timezone: 'Mars/Phobos',
            baseRateMinor: 2000,
            jurisdictionCode: 'US-FLSA',
            entries: [
              {
                id: 'm1',
                startUtc: '2026-07-06T13:00:00Z',
                endUtc: '2026-07-06T21:00:00Z',
                kind: 'WORKED',
              },
            ],
          },
          {
            // Valid record 3
            employeeId: 'emp-ok-2',
            payPeriod: { startDate: '2026-07-06', endDate: '2026-07-12' },
            timezone: 'America/Los_Angeles',
            baseRateMinor: 2500,
            jurisdictionCode: 'US-CA',
            policyOverrides: { overrideId: 'OVERTIME_ONLY', shiftPremiums: { mealPeriod: null } },
            entries: [
              {
                id: 'mon',
                startUtc: '2026-07-06T15:00:00Z',
                endUtc: '2026-07-07T01:00:00Z', // 10h = 8*$25 + 2*$37.50 = $275
                kind: 'WORKED',
              },
            ],
          },
        ],
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.summary.totalCount).toBe(4);
    expect(body.summary.succeededCount).toBe(2);
    expect(body.summary.failedCount).toBe(2);
    expect(body.summary.totalGrossPayMinor).toBe(16000 + 27500);

    expect(body.results[0].status).toBe('ok');
    expect(body.results[1].status).toBe('error');
    expect(body.results[1].error.code).toBe('VALIDATION_ERROR');
    expect(body.results[2].status).toBe('error');
    expect(body.results[2].error.code).toBe('DOMAIN_VALIDATION_ERROR');
    expect(body.results[3].status).toBe('ok');
  });

  it('POST /api/v1/payruns/diff computes deterministic hour and cent deltas for retroactive punch edits', async () => {
    const basePayload = {
      timecardId: 'tc-diff-1',
      employeeId: 'emp-diff-1',
      payPeriod: { startDate: '2026-07-06', endDate: '2026-07-12' },
      timezone: 'America/Los_Angeles',
      baseRateMinor: 2000,
      jurisdictionCode: 'US-CA',
      policyOverrides: { overrideId: 'OVERTIME_ONLY', shiftPremiums: { mealPeriod: null } },
      entries: [
        {
          id: 'mon',
          startUtc: '2026-07-06T15:00:00Z',
          endUtc: '2026-07-06T23:00:00Z', // 8h = $160
          kind: 'WORKED',
        },
      ],
    };

    const updatedPayload = {
      ...basePayload,
      entries: [
        {
          id: 'mon',
          startUtc: '2026-07-06T15:00:00Z',
          endUtc: '2026-07-07T04:00:00Z', // 13h = $320
          kind: 'WORKED',
        },
      ],
    };

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/payruns/diff',
      payload: {
        previousPayload: basePayload,
        updatedPayload,
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.hasChanges).toBe(true);
    expect(body.grossPayDeltaMinor).toBe(16000);
    expect(body.workedMinutesDelta).toBe(300);
    expect(body.workedHoursDelta).toBe(5);
    expect(body.beforeGrossPay.minorUnits).toBe(16000);
    expect(body.afterGrossPay.minorUnits).toBe(32000);
    expect(body.bucketDeltas).toEqual([
      {
        category: 'DOUBLE_TIME_DAILY',
        beforeMinutes: 0,
        afterMinutes: 60,
        deltaMinutes: 60,
        deltaHours: 1,
        beforeAmountMinor: 0,
        afterAmountMinor: 4000,
        deltaAmountMinor: 4000,
      },
      {
        category: 'OVERTIME_DAILY',
        beforeMinutes: 0,
        afterMinutes: 240,
        deltaMinutes: 240,
        deltaHours: 4,
        beforeAmountMinor: 0,
        afterAmountMinor: 12000,
        deltaAmountMinor: 12000,
      },
    ]);
  });

  it('POST /api/v1/payruns/batch returns 400 RFC 7807 Problem Details for empty or oversized (>100) batches', async () => {
    const emptyRes = await app.inject({
      method: 'POST',
      url: '/api/v1/payruns/batch',
      payload: { items: [] },
    });
    expect(emptyRes.statusCode).toBe(400);
    expect(emptyRes.headers['content-type']).toContain('application/problem+json');
    expect(emptyRes.json().status).toBe(400);

    const oversizedItems = Array.from({ length: 101 }, (_, i) => ({
      employeeId: `emp-${i}`,
    }));
    const oversizedRes = await app.inject({
      method: 'POST',
      url: '/api/v1/payruns/batch',
      payload: { items: oversizedItems },
    });
    expect(oversizedRes.statusCode).toBe(400);
    expect(oversizedRes.headers['content-type']).toContain('application/problem+json');
    expect(oversizedRes.json().status).toBe(400);
  });

  it('POST /api/v1/payruns/diff handles no-op diffs and returns 400/422 RFC 7807 errors on invalid payloads', async () => {
    const validPayload = {
      timecardId: 'tc-diff-noop',
      employeeId: 'emp-diff-2',
      payPeriod: { startDate: '2026-07-06', endDate: '2026-07-12' },
      timezone: 'America/New_York',
      baseRateMinor: 2000,
      jurisdictionCode: 'US-FLSA',
      entries: [
        {
          id: 'mon',
          startUtc: '2026-07-06T13:00:00Z',
          endUtc: '2026-07-06T21:00:00Z',
          kind: 'WORKED',
        },
      ],
    };

    const noopRes = await app.inject({
      method: 'POST',
      url: '/api/v1/payruns/diff',
      payload: {
        previousPayload: validPayload,
        updatedPayload: validPayload,
      },
    });
    expect(noopRes.statusCode).toBe(200);
    expect(noopRes.json().hasChanges).toBe(false);
    expect(noopRes.json().grossPayDeltaMinor).toBe(0);
    expect(noopRes.json().bucketDeltas).toEqual([]);

    const badSchemaRes = await app.inject({
      method: 'POST',
      url: '/api/v1/payruns/diff',
      payload: {
        previousPayload: validPayload,
        updatedPayload: { ...validPayload, baseRateMinor: -100 },
      },
    });
    expect(badSchemaRes.statusCode).toBe(400);
    expect(badSchemaRes.headers['content-type']).toContain('application/problem+json');

    const badDomainRes = await app.inject({
      method: 'POST',
      url: '/api/v1/payruns/diff',
      payload: {
        previousPayload: validPayload,
        updatedPayload: { ...validPayload, jurisdictionCode: 'US-UNKNOWN' },
      },
    });
    expect(badDomainRes.statusCode).toBe(422);
    expect(badDomainRes.headers['content-type']).toContain('application/problem+json');
    expect(badDomainRes.json().detail).toContain('Unsupported jurisdictionCode');
  });

  it('POST /api/v1/payruns/calculate emits HOLIDAY_CREDIT_OFFSET ledger entry in OFFSET_WEEKLY_OT mode', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/payruns/calculate',
      payload: {
        employeeId: 'emp-hol-http',
        payPeriod: { startDate: '2026-07-06', endDate: '2026-07-12' },
        timezone: 'America/New_York',
        baseRateMinor: 2000,
        jurisdictionCode: 'US-FLSA',
        holiday: {
          holidayDates: ['2026-07-06'],
          workedHolidayMultiplier: '2.0',
          creditMode: 'OFFSET_WEEKLY_OT',
        },
        entries: [
          { id: 'mon', startUtc: '2026-07-06T13:00:00Z', endUtc: '2026-07-06T21:00:00Z', kind: 'WORKED' },
          { id: 'tue', startUtc: '2026-07-07T13:00:00Z', endUtc: '2026-07-07T21:00:00Z', kind: 'WORKED' },
          { id: 'wed', startUtc: '2026-07-08T13:00:00Z', endUtc: '2026-07-08T21:00:00Z', kind: 'WORKED' },
          { id: 'thu', startUtc: '2026-07-09T13:00:00Z', endUtc: '2026-07-09T21:00:00Z', kind: 'WORKED' },
          { id: 'fri', startUtc: '2026-07-10T13:00:00Z', endUtc: '2026-07-10T21:00:00Z', kind: 'WORKED' },
          { id: 'sat', startUtc: '2026-07-11T13:00:00Z', endUtc: '2026-07-11T21:00:00Z', kind: 'WORKED' },
        ],
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    // 8h @ 2.0x ($320) + 32h @ 1.0x ($640) + 8h @ 1.5x ($240) - $80 credit = $1120.00
    expect(body.grossPay.minorUnits).toBe(112000);
    expect(body.ledger.totalCreditsAppliedMinor).toBe(-8000);
    expect(body.totalsByCategory['HOLIDAY_CREDIT_OFFSET'].amountMinor).toBe(-8000);
  });

  it('POST /api/v1/payruns/calculate computes multi-rate FLSA weighted-average regular rate via rateCode and rejects unknown rateCode with 422', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/payruns/calculate',
      payload: {
        employeeId: 'emp-mr-http',
        payPeriod: { startDate: '2026-07-06', endDate: '2026-07-12' },
        timezone: 'America/New_York',
        rates: [
          { code: 'WAREHOUSE', rateMinor: 2000, isPrimary: true },
          { code: 'LEAD', rateMinor: 3000 },
        ],
        jurisdictionCode: 'US-FLSA',
        entries: [
          { id: 'mon', startUtc: '2026-07-06T12:00:00Z', endUtc: '2026-07-06T22:00:00Z', kind: 'WORKED', rateCode: 'WAREHOUSE' },
          { id: 'tue', startUtc: '2026-07-07T12:00:00Z', endUtc: '2026-07-07T22:00:00Z', kind: 'WORKED', rateCode: 'WAREHOUSE' },
          { id: 'wed', startUtc: '2026-07-08T12:00:00Z', endUtc: '2026-07-08T22:00:00Z', kind: 'WORKED', rateCode: 'WAREHOUSE' },
          { id: 'thu', startUtc: '2026-07-09T12:00:00Z', endUtc: '2026-07-09T22:00:00Z', kind: 'WORKED', rateCode: 'LEAD' },
          { id: 'fri', startUtc: '2026-07-10T12:00:00Z', endUtc: '2026-07-10T22:00:00Z', kind: 'WORKED', rateCode: 'LEAD' },
        ],
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().grossPay.minorUnits).toBe(132000);

    const badRateRes = await app.inject({
      method: 'POST',
      url: '/api/v1/payruns/calculate',
      payload: {
        employeeId: 'emp-mr-bad',
        payPeriod: { startDate: '2026-07-06', endDate: '2026-07-12' },
        timezone: 'America/New_York',
        rates: [{ code: 'WAREHOUSE', rateMinor: 2000, isPrimary: true }],
        jurisdictionCode: 'US-FLSA',
        entries: [
          { id: 'mon', startUtc: '2026-07-06T12:00:00Z', endUtc: '2026-07-06T20:00:00Z', kind: 'WORKED', rateCode: 'UNKNOWN_CODE' },
        ],
      },
    });
    expect(badRateRes.statusCode).toBe(422);
    expect(badRateRes.json().detail).toContain('Unknown rateCode');
  });

  it('POST /api/v1/payruns/calculate returns 422 Problem Details for offset-less local wall-clock timestamps', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/payruns/calculate',
      payload: {
        employeeId: 'emp-no-offset',
        payPeriod: { startDate: '2026-12-01', endDate: '2026-12-07' },
        timezone: 'America/Los_Angeles',
        baseRateMinor: 2000,
        jurisdictionCode: 'US-FLSA',
        entries: [
          {
            id: 'shift-1',
            startUtc: '2026-12-01T09:00:00',
            endUtc: '2026-12-01T17:00:00Z',
            kind: 'WORKED',
          },
        ],
      },
    });

    expect(res.statusCode).toBe(422);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.json().detail).toContain('explicit UTC designator');
  });

  it('POST /api/v1/payruns/diff returns policyDecisionDiff when policies differ and empty array when policies match', async () => {
    const basePayload = {
      timecardId: 'tc-pdiff-http',
      employeeId: 'emp-pdiff',
      payPeriod: { startDate: '2026-07-06', endDate: '2026-07-12' },
      timezone: 'America/Los_Angeles',
      baseRateMinor: 1700,
      jurisdictionCode: 'US-CA',
      entries: [
        {
          id: 'mon',
          startUtc: '2026-07-06T15:00:00Z',
          endUtc: '2026-07-07T01:00:00Z',
          kind: 'WORKED',
        },
      ],
    };

    const sameRes = await app.inject({
      method: 'POST',
      url: '/api/v1/payruns/diff',
      payload: { previousPayload: basePayload, updatedPayload: basePayload },
    });
    expect(sameRes.statusCode).toBe(200);
    expect(sameRes.json().policyDecisionDiff).toEqual([]);

    const diffJurisRes = await app.inject({
      method: 'POST',
      url: '/api/v1/payruns/diff',
      payload: {
        previousPayload: basePayload,
        updatedPayload: { ...basePayload, jurisdictionCode: 'US-NV' },
      },
    });
    expect(diffJurisRes.statusCode).toBe(200);
    const diffBody = diffJurisRes.json();
    expect(diffBody.policyDecisionDiff).toHaveLength(1);
    expect(diffBody.policyDecisionDiff[0].change).toBe('ADDED');
    expect(diffBody.policyDecisionDiff[0].ruleId).toBe('NV_WAGE_THRESHOLD_1_5X_MIN_WAGE');
  });

  it('POST /payruns/calculate takes workdays for California premiums, and GET /rules lists the rules', async () => {
    const payload = {
      employeeId: 'emp-ca-premium',
      payPeriod: { startDate: '2026-07-06', endDate: '2026-07-12' },
      timezone: 'America/Los_Angeles',
      baseRateMinor: 2000,
      jurisdictionCode: 'US-CA',
      entries: [{ id: 'mon', startUtc: '2026-07-06T15:00:00Z', endUtc: '2026-07-06T23:00:00Z', kind: 'WORKED' }],
      workdays: [
        { date: '2026-07-06', missedRestPeriod: true },
        { date: '2026-07-07', scheduledMinutes: 480 },
      ],
    };
    const res = await app.inject({ method: 'POST', url: '/api/v1/payruns/calculate', payload });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.totalsByCategory).toMatchObject({
      MEAL_PERIOD_PREMIUM: { minutes: 60, amountMinor: 2000 },
      REST_PERIOD_PREMIUM: { minutes: 60, amountMinor: 2000 },
      REPORTING_TIME_PAY: { minutes: 240, amountMinor: 8000 },
    });
    expect(body.grossPay.minorUnits).toBe(28000);
    expect(body.workweekHours[0]).toMatchObject({ premiumPayMinutes: 360, premiumPayMinor: 12000 });

    const elsewhere = await app.inject({
      method: 'POST',
      url: '/api/v1/payruns/calculate',
      payload: { ...payload, jurisdictionCode: 'US-NV' },
    });
    expect(elsewhere.statusCode).toBe(422);

    const rules = (await app.inject({ method: 'GET', url: '/api/v1/rules' })).json().rules;
    const premiums = (id: string) => rules.find((r: { id: string }) => r.id === id).shiftPremiums;
    expect(premiums('US-CA').mealPeriod.ruleId).toBe('CA_MEAL_PERIOD_PREMIUM');
    expect(premiums('US-NV')).toBeUndefined();
  });

  it('GET /rules lists minimum wage and consecutive-hours rules', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/rules' });
    expect(res.statusCode).toBe(200);
    const co = res.json().rules.find((r: { id: string }) => r.id === 'US-CO');
    expect(co.minimumWage.ruleId).toBe('CO_STATE_MINIMUM_WAGE');
    expect(co.consecutiveHoursRule.afterMinutes).toBe(720);
  });

  it('POST /payruns/calculate returns 422 below minimum wage and accepts a local override', async () => {
    const payload = {
      employeeId: 'emp-mw',
      payPeriod: { startDate: '2026-07-06', endDate: '2026-07-12' },
      timezone: 'America/Los_Angeles',
      baseRateMinor: 1500,
      jurisdictionCode: 'US-CA',
      workdays: [{ date: '2026-07-06', mealPeriod: 'PROVIDED' }],
      entries: [
        { id: 'mon', startUtc: '2026-07-06T15:00:00Z', endUtc: '2026-07-06T23:00:00Z', kind: 'WORKED' },
      ],
    };
    const low = await app.inject({ method: 'POST', url: '/api/v1/payruns/calculate', payload });
    expect(low.statusCode).toBe(422);
    expect(low.json().detail).toContain('minimum wage');

    const overridden = await app.inject({
      method: 'POST',
      url: '/api/v1/payruns/calculate',
      payload: {
        ...payload,
        policyOverrides: {
          overrideId: 'LOCAL',
          minimumWage: {
            ruleId: 'LOCAL_MIN',
            schedule: [{ effectiveDate: '2026-01-01', hourlyMinor: 1500 }],
          },
        },
      },
    });
    expect(overridden.statusCode).toBe(200);
    expect(overridden.json().grossPay.minorUnits).toBe(12000);
  });

  it('applies local minimum wages by localityCode and lists them in GET /rules', async () => {
    const send = async (extra: Record<string, unknown>, entry: Record<string, unknown> = {}) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/payruns/calculate',
        payload: {
          employeeId: 'emp-local',
          payPeriod: { startDate: '2027-01-04', endDate: '2027-01-10' },
          timezone: 'America/Los_Angeles',
          baseRateMinor: 1800,
          jurisdictionCode: 'US-CA',
          entries: [
            { id: 'mon', startUtc: '2027-01-04T17:00:00Z', endUtc: '2027-01-04T21:00:00Z', kind: 'WORKED', ...entry },
          ],
          ...extra,
        },
      });
    const covered = await send({ localityCode: 'US-CA-OAKLAND' });
    expect(covered.statusCode).toBe(200);
    const sonoma = await send({ localityCode: 'US-CA-SONOMA', employerSize: 26 });
    expect(sonoma.statusCode).toBe(422);
    expect(sonoma.json().detail).toContain('City of Sonoma minimum wage of $19.10/hr');
    expect((await send({ localityCode: 'US-CA-SONOMA', employerSize: 25 })).statusCode).toBe(200);
    expect((await send({ localityCode: 'US-CA-SONOMA' })).json().detail).toContain('employerSize');
    expect((await send({ localityCode: 'US-CA-SAN-JOSE' }, { localityCode: null })).statusCode).toBe(200);
    expect((await send({}, { localityCode: 'US-CA-SAN-JOSE' })).statusCode).toBe(422);

    const rules = (await app.inject({ method: 'GET', url: '/api/v1/rules' })).json().rules;
    const locals = (id: string) => rules.find((r: { id: string }) => r.id === id).localMinimumWages;
    expect(locals('US-CA')).toHaveLength(40);
    expect(locals('US-CO').map((l: { code: string }) => l.code)).toEqual([
      'US-CO-BOULDER',
      'US-CO-BOULDER-COUNTY',
      'US-CO-DENVER',
      'US-CO-EDGEWATER',
    ]);
    expect(locals('US-NV')).toEqual([]);
  });

  describe('additional earnings', () => {
    const payload = (extra: Record<string, unknown>, entry: Record<string, unknown> = {}) => ({
      employeeId: 'emp-earn',
      payPeriod: { startDate: '2026-07-06', endDate: '2026-07-12' },
      timezone: 'America/Los_Angeles',
      baseRateMinor: 2000,
      jurisdictionCode: 'US-FLSA',
      entries: ['06', '07', '08', '09', '10'].map((d) => ({
        id: `shift-${d}`,
        startUtc: `2026-07-${d}T15:00:00Z`,
        endUtc: `2026-07-${String(Number(d) + 1).padStart(2, '0')}T01:00:00Z`,
        kind: 'WORKED' as const,
        ...entry,
      })),
      ...extra,
    });
    const post = (body: unknown) =>
      app.inject({ method: 'POST', url: '/api/v1/payruns/calculate', payload: body as object });

    it('pays a commission and an hourly differential, and the overtime they add', async () => {
      const res = await post(
        payload({
          additionalEarnings: [
            { id: 'com', type: 'COMMISSION', amountMinor: 10000, earnedOn: '2026-07-10' },
            { id: 'night', type: 'SHIFT_DIFFERENTIAL', hourlyMinor: 200, entryIds: ['shift-06', 'shift-07'] },
          ],
        }),
      );
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.totalsByCategory['EARNINGS_OVERTIME_TRUE_UP']).toEqual({ minutes: 600, amountMinor: 1400 });
      expect(body.grossPay.minorUnits).toBe(110000 + 10000 + 4000 + 1400);
      expect(body.workweekHours[0].totalEarningsMinor).toBe(125400);
    });

    it('accepts paidByOutput and tipCreditMinor entries, and a tip credit override', async () => {
      const pieces = await post(
        payload({ additionalEarnings: [{ id: 'p', type: 'PIECE_RATE', amountMinor: 52300, earnedOn: '2026-07-06' }] }, { paidByOutput: true }),
      );
      expect(pieces.json().grossPay.minorUnits).toBe(57530);
      const tipped = {
        baseRateMinor: 213,
        additionalEarnings: [{ id: 't', type: 'CASH_TIPS', amountMinor: 30000, earnedOn: '2026-07-06' }],
      };
      expect((await post(payload(tipped, { tipCreditMinor: 512 }))).json().grossPay.minorUnits).toBe(14275);
      const none = await post(
        payload({ ...tipped, policyOverrides: { overrideId: 'no-credit', tipCredit: null } }, { tipCreditMinor: 512 }),
      );
      expect(none.statusCode).toBe(422);
    });

    it('returns 422 for dates outside the pay period and for output hours that also have a rate', async () => {
      const earning = { id: 'c', type: 'COMMISSION', amountMinor: 100 };
      const bodies = [
        payload({ additionalEarnings: [{ ...earning, earnedOn: '2026-06-28' }] }),
        payload({ additionalEarnings: [{ ...earning, paidOn: '2026-07-13', earnedWorkweekKeys: ['2026-07-06'] }] }),
        payload({}, { paidByOutput: true, rateMinor: 2000 }),
      ];
      for (const body of bodies) expect((await post(body)).statusCode).toBe(422);
    });
  });

  describe('nondiscretionary bonus true-up', () => {
    const basePayload = {
      employeeId: 'emp-bonus',
      payPeriod: { startDate: '2026-07-06', endDate: '2026-07-12' },
      timezone: 'America/Los_Angeles',
      baseRateMinor: 2000,
      jurisdictionCode: 'US-FLSA',
    };
    // 10h shifts: 15:00Z-01:00Z next day.
    const entries = ['06', '07', '08', '09', '10'].map((d) => ({
      id: `shift-${d}`,
      startUtc: `2026-07-${d}T15:00:00Z`,
      endUtc: `2026-07-${String(Number(d) + 1).padStart(2, '0')}T01:00:00Z`,
      kind: 'WORKED' as const,
    }));

    it('pays the bonus, trues up prior-week overtime and returns workweekHours', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/payruns/calculate',
        payload: {
          ...basePayload,
          entries,
          bonuses: [
            {
              id: 'q3-attendance',
              amountMinor: 26000,
              bonusType: 'PRODUCTION',
              paidOn: '2026-07-10',
              earnedWorkweekKeys: ['2026-06-22', '2026-06-29', '2026-07-06'],
            },
          ],
          priorWorkweeks: [
            { workweekKey: '2026-06-22', workedMinutes: 2700, overtime: [{ multiplier: '1.5', minutes: 300 }] },
            { workweekKey: '2026-06-29', workedMinutes: 2400, overtime: [] },
          ],
        },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.totalsByCategory['NONDISCRETIONARY_BONUS'].amountMinor).toBe(26000);
      expect(body.totalsByCategory['BONUS_OVERTIME_TRUE_UP']).toEqual({ minutes: 900, amountMinor: 481 + 867 });
      expect(body.grossPay.minorUnits).toBe(110000 + 26000 + 481 + 867);
      // Earnings include the current week's true-up, which is overtime pay.
      expect(body.workweekHours).toEqual([
        {
          workweekKey: '2026-07-06',
          workedMinutes: 3000,
          overtime: [{ multiplier: '1.5', minutes: 600 }],
          totalEarningsMinor: 110000 + 867,
        },
      ]);
      // The prior week that was trued up comes back for the caller to store.
      expect(body.revisedPriorWorkweeks).toEqual([
        { workweekKey: '2026-06-22', workedMinutes: 2700, overtime: [{ multiplier: '1.5', minutes: 300 }] },
      ]);
    });

    it('returns 422 when a bonus week has no hours supplied', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/payruns/calculate',
        payload: {
          ...basePayload,
          entries,
          bonuses: [
            {
              id: 'b',
              amountMinor: 5000,
              bonusType: 'FLAT_SUM',
              paidOn: '2026-07-10',
              earnedWorkweekKeys: ['2026-06-29', '2026-07-06'],
            },
          ],
        },
      });
      expect(res.statusCode).toBe(422);
      expect(res.json().detail).toContain('priorWorkweeks');
    });

    it('returns 422 when the bonus is paid outside the pay period', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/payruns/calculate',
        payload: {
          ...basePayload,
          entries,
          bonuses: [
            { id: 'b', amountMinor: 5000, bonusType: 'FLAT_SUM', paidOn: '2026-07-20', earnedWorkweekKeys: ['2026-07-06'] },
          ],
        },
      });
      expect(res.statusCode).toBe(422);
    });

    it('computes a percentage-of-total-earnings bonus with no true-up', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/payruns/calculate',
        payload: {
          ...basePayload,
          entries,
          bonuses: [
            {
              id: 'q3-pct',
              bonusType: 'PERCENT_OF_TOTAL_EARNINGS',
              percentOfEarnings: '10',
              paidOn: '2026-07-10',
              earnedWorkweekKeys: ['2026-07-06'],
            },
          ],
        },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.totalsByCategory['NONDISCRETIONARY_BONUS'].amountMinor).toBe(11000);
      expect(body.totalsByCategory['BONUS_OVERTIME_TRUE_UP']).toBeUndefined();
      expect(body.workweekHours[0].totalEarningsMinor).toBe(110000);
    });

    it('returns 422 for a percentage bonus that also gives an amount', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/payruns/calculate',
        payload: {
          ...basePayload,
          entries,
          bonuses: [
            {
              id: 'q3-pct',
              amountMinor: 100,
              bonusType: 'PERCENT_OF_TOTAL_EARNINGS',
              percentOfEarnings: '10',
              paidOn: '2026-07-10',
              earnedWorkweekKeys: ['2026-07-06'],
            },
          ],
        },
      });
      expect(res.statusCode).toBe(422);
      expect(res.json().detail).toContain('percentOfEarnings');
    });
  });

  describe('Salaried pay', () => {
    const { baseRateMinor: _rate, ...unpaid } = { ...week('2026-07-06', 9), policyOverrides: undefined };
    const send = (salary: object, extra: object = {}) =>
      app.inject({ method: 'POST', url: '/api/v1/payruns/calculate', payload: { ...unpaid, salary, ...extra } });
    const terms = { amountMinor: 100_000, payFrequency: 'WEEKLY' };

    it('pays a salary with overtime, and an exempt one without', async () => {
      const overtime = await send({ ...terms, exemption: 'NONE' });
      expect(overtime.statusCode).toBe(200);
      expect(overtime.json().grossPay.minorUnits).toBe(118_750);

      const exempt = await send(
        { ...terms, exemption: 'EXECUTIVE', unpaidAbsences: [{ date: '2026-07-10', reason: 'SICKNESS' }] },
        { entries: [] },
      );
      expect(exempt.statusCode).toBe(200);
      expect(exempt.json().grossPay.minorUnits).toBe(80_000);
      expect(exempt.json().totalsByCategory.SALARY_DEDUCTION.amountMinor).toBe(-20_000);
    });

    it('returns 422 for an exempt salary below the minimum, unless the check is overridden', async () => {
      const low = { ...terms, amountMinor: 60_000, exemption: 'EXECUTIVE' };
      const res = await send(low);
      expect(res.statusCode).toBe(422);
      expect(res.json().detail).toContain('$684.00 a week');
      const off = await send(low, { policyOverrides: { overrideId: 'x', exemptSalary: null } });
      expect(off.statusCode).toBe(200);
    });

    it('returns 400 when the exemption is left out, so it is always a deliberate choice', async () => {
      expect((await send(terms)).statusCode).toBe(400);
    });

    it('lists the minimum salary of every jurisdiction in GET /rules', async () => {
      const { rules } = (await app.inject({ method: 'GET', url: '/api/v1/rules' })).json();
      const california = rules.find((r: { id: string }) => r.id === 'US-CA');
      expect(california.exemptSalary.schedule.at(-1)).toEqual({ effectiveDate: '2027-01-01', weeklyMinor: 139_200 });
      expect(california.exemptSalary.computerSchedule).toHaveLength(2);
      expect(rules.every((r: { exemptSalary?: object }) => r.exemptSalary)).toBe(true);
    });
  });
});
