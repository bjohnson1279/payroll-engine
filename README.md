# Payroll Engine

Deterministic, auditable hourly payroll and overtime calculation engine built with TypeScript, Domain-Driven Design (DDD), Fastify, Zod, and OpenAPI/Swagger.

> **Legal Disclaimer:** The jurisdiction rule presets (`US-FLSA`, `US-CA`, `US-NV`, `US-AK`, `US-CO`, `PR`) and holiday policies in this repository are **illustrative, configurable engineering models** and do **not** constitute legal, tax, or payroll compliance advice. Always verify policy configurations with qualified counsel before production use. See [COMPLIANCE_NOTES.md](./COMPLIANCE_NOTES.md) for details.

## Rounding & Crediting Invariants

- **Money & Rounding:** Monetary values are represented in integer minor units (e.g., USD cents) using `Money` backed by `decimal.js` for exact intermediate arithmetic (`rate * minutes / 60 * multiplier`), with explicit per-line rounding (`HALF_EVEN` default or `HALF_UP`).
- **Timestamps & Timezones:** All intervals are stored in UTC ISO-8601 with explicit IANA timezones (`luxon`), handling local midnight splits and DST transitions deterministically.
- **No Pyramiding:** Hours already classified as daily OT, double-time, or 7th-day OT do not double-count into weekly >40h overtime.
- **Holiday Policies:**
  - Unworked holiday pay (`UNWORKED_HOLIDAY`) is excluded from overtime hour thresholds and regular-rate OT base by default (configurable).
  - Worked holiday premiums support explicit `NON_PYRAMIDING`, `OFFSET_WEEKLY_OT` (FLSA §7(e)(6)/§7(h) style negative `HOLIDAY_CREDIT_OFFSET` line capped at weekly OT premium owed), and `STACK` modes.
- **Input Safeguards:** Worked hours below the jurisdiction or local minimum wage, overlapping worked/PTO/holiday intervals, and single intervals over 24h (configurable via `maxIntervalMinutes`) are rejected with `422` instead of being paid.
- **Determinism & Auditability:** Recalculating the same inputs (regardless of entry ordering) produces byte-for-byte identical `PayStatement`s, and every pay line links to an `AuditEntry` explaining the rule, hours, multiplier, and credit/rounding decision.

## Architecture

- **`src/domain/`** — Pure domain layer (zero HTTP, Fastify, Zod, or database imports):
  - Value Objects: `Money`, `WorkInterval`, `PolicyConfig` (`PolicyRuleSet`), `AuditEntry`
  - Entities: `Timecard`, `PayStatement`, `PayLedger`, `PayStatementDiff`
  - Services: `WorkdaySegmenter`, `OvertimeClassifier`, `HolidayCreditResolver`, `ShiftPremiumCalculator`, `AdditionalEarningsCalculator`, `BonusOvertimeCalculator`, `PayrollEngine`
  - Jurisdiction Presets: `US-FLSA`, `US-CA`, `US-NV`, `US-AK`, `US-CO`, `PR`, plus 4/10 alternative workweek and employer coverage overrides
- **`src/application/`** — Use-case orchestration (`CalculatePayrunUseCase`) and Zod input/output schemas (`schemas.ts`)
- **`src/infrastructure/`** — JSON `FixtureLoader`, CLI runner (`cli.ts`), and stateless Fastify HTTP API (`http/`) with OpenAPI 3.1/Swagger UI and RFC 7807 error handling

## Quick Start

```bash
npm install
npm test
npm run typecheck
npm run build
npm run cli -- fixtures/ca-8h-12h-7th-day.json --summary
API_AUTH=off npm run server   # local use only; see Authentication
```

### Run with Docker

```bash
# Build and start with Docker Compose
API_AUTH=off docker compose up --build

# Or build and run directly
docker build -t payroll-calc-engine .
docker run --rm -p 3000:3000 -e API_AUTH=off payroll-calc-engine

# Run the CLI against a bundled fixture inside the container
docker run --rm payroll-calc-engine \
  node dist/src/infrastructure/cli.js fixtures/ca-8h-12h-7th-day.json --summary
```

Once running (default `http://localhost:3000`):

- **Interactive Swagger UI:** `http://localhost:3000/docs`
- **OpenAPI 3.1 JSON Spec:** `http://localhost:3000/docs/json`

Every response includes `X-Engine-Version` and `X-Correlation-Id` traceability headers, and errors follow RFC 7807 (`application/problem+json` — `401` for a missing or unknown API key, `429` over the rate limit, `400` for schema validation errors with field paths, `422` for domain invariant violations).

## Authentication and Rate Limiting

Every `/api/v1` endpoint except `/health` needs an API key. The server **does not start** without `API_KEYS`, unless `API_AUTH=off` is set for local use.

```bash
npm run keys:create -- acme
# or, from the image:
docker run --rm payroll-calc-engine node dist/src/infrastructure/apiKeyCli.js acme
```

This prints the key, which goes to the client, and an `acme:<sha256>` entry for the server. The server only ever holds the hash, so a lost key cannot be recovered, only replaced. The client sends the key with each request:

```bash
export API_KEY=pk_...
curl -s http://localhost:3000/api/v1/rules -H "Authorization: Bearer $API_KEY" | jq
```

| Variable | Default | Meaning |
| --- | --- | --- |
| `API_KEYS` | none | Comma-separated `client:sha256` entries |
| `API_AUTH` | `on` | `off` lets anyone call the API |
| `RATE_LIMIT_PER_MINUTE` | `120` | Requests per client per minute, over all its keys. `/payruns/batch` has its own limit of a tenth of this (12), because a full batch takes most of a second of CPU |

- **Rotate a key:** add a second entry with the same client name, restart, move the client over, then remove the old entry. **Revoke** by removing the entry and restarting.
- **Limits:** responses carry `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset`, and a `429` adds `Retry-After` in seconds.
- **Several instances:** each process counts on its own, so clients get the limit once per instance. Give `@fastify/rate-limit` a shared Redis store in `accessControl.ts` before scaling out or running on Lambda.
- **Not covered:** `/health`, `/docs` and requests with bad keys are not rate limited. Use HTTPS, and put a proxy or firewall in front of a public server.
- Every client may use every endpoint. Request logs name the `client`.

## API Endpoints (`/api/v1`)

### 1. Health Check

```bash
curl -s http://localhost:3000/api/v1/health | jq
```

### 2. List Supported Jurisdiction Rules

```bash
curl -s http://localhost:3000/api/v1/rules -H "Authorization: Bearer $API_KEY" | jq
```

### 3. Preview / Calculate Single Payrun (`POST /api/v1/payruns/preview` & `POST /api/v1/payruns/calculate`)

```bash
curl -s -X POST http://localhost:3000/api/v1/payruns/preview \
  -H "Authorization: Bearer $API_KEY" \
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

#### Nondiscretionary bonuses and the overtime true-up

Pass `bonuses` to pay a nondiscretionary bonus and the overtime it adds to the regular rate of every workweek it was earned in. Weeks before this pay run go in `priorWorkweeks`, copied from the `workweekHours` of the statements that covered them (the engine keeps no history):

```json
{
  "bonuses": [
    {
      "id": "q3-attendance",
      "amountMinor": 26000,
      "bonusType": "PRODUCTION",
      "paidOn": "2026-07-10",
      "earnedWorkweekKeys": ["2026-06-22", "2026-06-29", "2026-07-06"],
      "allocation": "EQUAL_PER_WEEK"
    }
  ],
  "priorWorkweeks": [
    { "workweekKey": "2026-06-22", "workedMinutes": 2700, "overtime": [{ "multiplier": "1.5", "minutes": 300 }] },
    { "workweekKey": "2026-06-29", "workedMinutes": 2400, "overtime": [] }
  ]
}
```

The result has a `NONDISCRETIONARY_BONUS` line for the bonus and a `BONUS_OVERTIME_TRUE_UP` line per workweek and overtime multiplier. `US-CA` prices `FLAT_SUM` bonuses by the *Alvarado* method; see [COMPLIANCE_NOTES.md](./COMPLIANCE_NOTES.md).

A bonus figured as a percentage of total earnings gives `percentOfEarnings` instead of `amountMinor`. The engine computes it from each earned week's straight-time and overtime earnings (`totalEarningsMinor`), and no true-up is owed on it (29 CFR 778.210):

```json
{ "id": "q3-pct", "bonusType": "PERCENT_OF_TOTAL_EARNINGS", "percentOfEarnings": "10", "paidOn": "2026-07-10", "earnedWorkweekKeys": ["2026-06-29", "2026-07-06"] }
```

With `holiday.creditMode: "OFFSET_WEEKLY_OT"`, worked-holiday premium a week left unused is credited against that week's bonus true-up (a `HOLIDAY_CREDIT_OFFSET` line with rule `FLSA_7H2_HOLIDAY_CREDIT_VS_BONUS_OVERTIME`).

Store every statement's `workweekHours`, and replace stored weeks with its `revisedPriorWorkweeks`: a true-up adds to a prior week's earnings and a credit uses up its holiday premium, so the next bonus starts from the right figures.

#### Shift differentials, commissions, piece rates and tips

Pass other pay in `additionalEarnings`. It is paid on its own line, and the overtime it adds to the regular rate is paid as one `EARNINGS_OVERTIME_TRUE_UP` line per workweek and overtime multiplier:

```json
{
  "additionalEarnings": [
    { "id": "night", "type": "SHIFT_DIFFERENTIAL", "hourlyMinor": 200, "entryIds": ["mon", "tue"] },
    { "id": "weekend", "type": "SHIFT_DIFFERENTIAL", "amountMinor": 1500, "earnedOn": "2026-07-11" },
    { "id": "wk28", "type": "COMMISSION", "amountMinor": 10000, "earnedOn": "2026-07-10" },
    { "id": "june", "type": "COMMISSION", "amountMinor": 40000, "paidOn": "2026-07-10", "earnedWorkweekKeys": ["2026-06-22", "2026-06-29"] },
    { "id": "tips", "type": "TIPS", "amountMinor": 8000, "earnedOn": "2026-07-10" }
  ]
}
```

- **Types:** `SHIFT_DIFFERENTIAL`, `COMMISSION`, `PIECE_RATE`, `SERVICE_CHARGE` (a mandatory charge passed on to the employee), `TIPS` (paid through payroll) and `CASH_TIPS` (kept by the employee, reported only). **Tips never raise overtime.**
- **Hours paid only by piece or commission:** mark the entry `"paidByOutput": true` and give it no rate. The workweek's piece, commission and service-charge pay must cover minimum wage for those hours, or the pay run is rejected.
- **Tip credit:** give the cash wage as the rate and `"tipCreditMinor"` on the entry. Overtime is then figured on the full minimum wage. Rejected in `US-CA`, `US-NV` and `US-AK`, which allow no tip credit, and when the week's tips do not cover it.
- **Workweek split over two pay periods:** repeat the earlier period's earnings with their original `earnedOn` (up to 7 days before `payPeriod.startDate`), next to `priorPeriodEntries`. They are counted but not paid again.
- **Paid later or over several weeks:** use `paidOn` and `earnedWorkweekKeys`, with earlier weeks in `priorWorkweeks`, as for a bonus.

#### City and county minimum wages

Name the place with `localityCode`, and the higher of its rate and the state's applies. 40 California and 4 Colorado localities are built in; `GET /rules` lists their codes and rates. [docs/wage-rate-check.md](./docs/wage-rate-check.md) describes how new rates are found and added.

```json
{
  "jurisdictionCode": "US-CA",
  "localityCode": "US-CA-SAN-FRANCISCO",
  "entries": [
    { "id": "mon", "startUtc": "2027-01-04T17:00:00Z", "endUtc": "2027-01-04T21:00:00Z", "kind": "WORKED" },
    { "id": "tue", "startUtc": "2027-01-05T17:00:00Z", "endUtc": "2027-01-05T21:00:00Z", "kind": "WORKED", "localityCode": "US-CA-OAKLAND" },
    { "id": "wed", "startUtc": "2027-01-06T17:00:00Z", "endUtc": "2027-01-06T21:00:00Z", "kind": "WORKED", "localityCode": null }
  ]
}
```

- An entry's own `localityCode` wins over the pay run's; `null` means no local rate applies. **Without a code, only the state rate is checked.**
- Hayward, Novato and Sonoma set rates by employer size, so they also need `employerSize`.
- The audit trail warns when work falls on a date the loaded rates do not cover, such as July 2027 in cities that adjust every July.
- For a place or industry rate that is not listed, use `policyOverrides.minimumWage`.

#### California break and shift premiums

`US-CA` pays missed meal periods, split shifts, missed rest periods and reporting time as separate lines. Meal periods and split shifts are read from the gaps between `WORKED` entries, so **an unbroken entry of more than 5 hours owes a meal premium**. Use `workdays` for what the entries cannot show:

```json
{
  "workdays": [
    { "date": "2026-07-06", "missedRestPeriod": true },
    { "date": "2026-07-07", "mealPeriod": "PROVIDED" },
    { "date": "2026-07-08", "waivedMealPeriods": ["FIRST"] },
    { "date": "2026-07-09", "scheduledMinutes": 480 },
    { "date": "2026-07-10", "secondReportEntryIds": ["fri-callback"] }
  ]
}
```

`scheduledMinutes` means the employee reported for a shift of that length; leave it out for an absence. If your time source does not record meals, turn the meal rule off with `"policyOverrides": { "overrideId": "no-meal-records", "shiftPremiums": { "mealPeriod": null } }`. Rules and sources are in [COMPLIANCE_NOTES.md](./COMPLIANCE_NOTES.md).

### 4. Batch Payrun Evaluation (`POST /api/v1/payruns/batch`)

Isolates per-record schema or domain validation errors without failing valid records in the batch (up to 100 items per request, 12 requests per minute by default):

```bash
curl -s -X POST http://localhost:3000/api/v1/payruns/batch \
  -H "Authorization: Bearer $API_KEY" \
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
  -H "Authorization: Bearer $API_KEY" \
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
