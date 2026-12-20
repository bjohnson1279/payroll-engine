# Payroll Engine

Deterministic, auditable hourly payroll and overtime calculation engine built with TypeScript, Domain-Driven Design (DDD), Fastify, Zod, and OpenAPI/Swagger.

> **Disclaimer:** See [COMPLIANCE_NOTES.md](./COMPLIANCE_NOTES.md). The jurisdiction rule presets in this repository are configurable engineering models, not legal or tax advice.

## Architecture

- **`src/domain/`** — Pure domain layer (zero HTTP, Fastify, Zod, or database imports):
  - Value Objects: `Money`, `WorkInterval`, `PolicyConfig` (`PolicyRuleSet`), `AuditEntry`
  - Entities: `Timecard`, `PayStatement`, `PayLedger`, `PayStatementDiff`
  - Services: `WorkdaySegmenter`, `OvertimeClassifier`, `HolidayCreditResolver`, `PayrollEngine`
  - Jurisdiction Presets: `US-FLSA`, `US-CA`, `US-NV`, `US-AK`, `US-CO`, `PR`, plus 4/10 alternative workweek and employer coverage overrides
- **`src/application/`** — Use-case orchestration (`CalculatePayrunUseCase`)
- **`src/infrastructure/http/`** — Stateless Fastify HTTP API, Zod schemas (single source of truth for validation & OpenAPI 3.1), RFC 7807 error handler, and Swagger UI

## Quick Start

```bash
npm install
npm test
npm run typecheck
npm run build
npm run server
```

Once running (default `http://localhost:3000`):

- **Interactive Swagger UI:** `http://localhost:3000/docs`
- **OpenAPI 3.1 JSON Spec:** `http://localhost:3000/docs/json`

Every response includes `X-Engine-Version` and `X-Correlation-Id` traceability headers, and errors follow RFC 7807 (`application/problem+json` — `400` for schema validation errors with field paths, `422` for domain invariant violations).

## API Endpoints (`/api/v1`)

### 1. Health Check

```bash
curl -s http://localhost:3000/api/v1/health | jq
```

### 2. List Supported Jurisdiction Rules

```bash
curl -s http://localhost:3000/api/v1/rules | jq
```

### 3. Calculate Single Payrun (`POST /api/v1/payruns/calculate`)

```bash
curl -s -X POST http://localhost:3000/api/v1/payruns/calculate \
  -H "Content-Type: application/json" \
  -H "X-Correlation-Id: demo-calc-001" \
  -d '{
    "employeeId": "emp-ca-1",
    "payPeriod": { "startDate": "2026-07-06", "endDate": "2026-07-12" },
    "timezone": "America/Los_Angeles",
    "baseRateMinor": 2000,
    "jurisdictionCode": "US-CA",
    "entries": [
      {
        "id": "mon-14h",
        "startUtc": "2026-07-06T15:00:00Z",
        "endUtc": "2026-07-07T05:00:00Z",
        "kind": "WORKED"
      }
    ]
  }' | jq
```

### 4. Batch Payrun Evaluation (`POST /api/v1/payruns/batch`)

Isolates per-record schema or domain validation errors without failing valid records in the batch (up to 100 items per request):

```bash
curl -s -X POST http://localhost:3000/api/v1/payruns/batch \
  -H "Content-Type: application/json" \
  -d '{
    "items": [
      {
        "employeeId": "emp-flsa-1",
        "payPeriod": { "startDate": "2026-07-06", "endDate": "2026-07-12" },
        "timezone": "America/New_York",
        "baseRateMinor": 2000,
        "jurisdictionCode": "US-FLSA",
        "entries": [
          {
            "id": "mon",
            "startUtc": "2026-07-06T13:00:00Z",
            "endUtc": "2026-07-06T21:00:00Z",
            "kind": "WORKED"
          }
        ]
      }
    ]
  }' | jq
```

### 5. Retroactive Adjustment Diff (`POST /api/v1/payruns/diff`)

Computes deterministic net hour and cent deltas per pay bucket between two payloads:

```bash
curl -s -X POST http://localhost:3000/api/v1/payruns/diff \
  -H "Content-Type: application/json" \
  -d '{
    "previousPayload": {
      "timecardId": "tc-retro-1",
      "employeeId": "emp-ca-1",
      "payPeriod": { "startDate": "2026-07-06", "endDate": "2026-07-12" },
      "timezone": "America/Los_Angeles",
      "baseRateMinor": 2000,
      "jurisdictionCode": "US-CA",
      "entries": [
        { "id": "mon", "startUtc": "2026-07-06T15:00:00Z", "endUtc": "2026-07-06T23:00:00Z", "kind": "WORKED" }
      ]
    },
    "updatedPayload": {
      "timecardId": "tc-retro-1",
      "employeeId": "emp-ca-1",
      "payPeriod": { "startDate": "2026-07-06", "endDate": "2026-07-12" },
      "timezone": "America/Los_Angeles",
      "baseRateMinor": 2000,
      "jurisdictionCode": "US-CA",
      "entries": [
        { "id": "mon", "startUtc": "2026-07-06T15:00:00Z", "endUtc": "2026-07-07T04:00:00Z", "kind": "WORKED" }
      ]
    }
  }' | jq
```
