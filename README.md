# Payroll Engine

Deterministic, auditable hourly and salaried payroll and overtime calculation engine built with TypeScript, Domain-Driven Design (DDD), Fastify, Zod, and OpenAPI/Swagger.

> **Legal Disclaimer:** The jurisdiction rule presets (`US-FLSA`, `US-CA`, `US-NV`, `US-AK`, `US-CO`, `PR`) and holiday policies in this repository are **illustrative, configurable engineering models** and do **not** constitute legal, tax, or payroll compliance advice. Always verify policy configurations with qualified counsel before production use. See [COMPLIANCE_NOTES.md](./COMPLIANCE_NOTES.md) for details.

## Rounding & Crediting Invariants

- **Money & Rounding:** Monetary values are represented in integer minor units (e.g., USD cents) using `Money` backed by `decimal.js` for exact intermediate arithmetic (`rate * minutes / 60 * multiplier`), with explicit per-line rounding (`HALF_EVEN` default or `HALF_UP`).
- **Timestamps & Timezones:** All intervals are stored in UTC ISO-8601 with explicit IANA timezones (`luxon`), handling local midnight splits and DST transitions deterministically.
- **No Pyramiding:** Hours already classified as daily OT, double-time, or 7th-day OT do not double-count into weekly >40h overtime.
- **Holiday Policies:**
  - Unworked holiday pay (`UNWORKED_HOLIDAY`) is excluded from overtime hour thresholds and regular-rate OT base by default (configurable).
  - Worked holiday premiums support explicit `NON_PYRAMIDING`, `OFFSET_WEEKLY_OT` (FLSA §7(e)(6)/§7(h) style negative `HOLIDAY_CREDIT_OFFSET` line capped at weekly OT premium owed), and `STACK` modes.
- **Input Safeguards:** Worked hours below the jurisdiction or local minimum wage, exempt salaries below the jurisdiction's minimum or reduced in ways the law does not allow, overlapping worked/PTO/holiday intervals, and single intervals over 24h (configurable via `maxIntervalMinutes`) are rejected with `422` instead of being paid.
- **Determinism & Auditability:** Recalculating the same inputs (regardless of entry ordering) produces byte-for-byte identical `PayStatement`s, and every pay line links to an `AuditEntry` explaining the rule, hours, multiplier, and credit/rounding decision.

## Architecture

- **`src/domain/`** — Pure domain layer (zero HTTP, Fastify, Zod, or database imports):
  - Value Objects: `Money`, `WorkInterval`, `PolicyConfig` (`PolicyRuleSet`), `AuditEntry`
  - Entities: `Timecard`, `PayStatement`, `PayLedger`, `PayStatementDiff`
  - Services: `WorkdaySegmenter`, `OvertimeClassifier`, `HolidayCreditResolver`, `ShiftPremiumCalculator`, `AdditionalEarningsCalculator`, `BonusOvertimeCalculator`, `PayrollEngine`
  - Jurisdiction Presets: `US-FLSA`, `US-CA`, `US-NV`, `US-AK`, `US-CO`, `PR`, plus 4/10 alternative workweek and employer coverage overrides
- **`src/application/`** — Use-case orchestration (`CalculatePayrunUseCase`), saved pay runs (`PayrunService`, `PayrunHistory`) and Zod input/output schemas (`schemas.ts`)
- **`src/infrastructure/`** — JSON `FixtureLoader`, CLI runner (`cli.ts`), Fastify HTTP API (`http/`) with OpenAPI 3.1/Swagger UI and RFC 7807 error handling, Postgres storage (`postgres/`), and the Lambda handler (`lambda.ts`)

## Quick Start

```bash
npm install
npm test
npm run typecheck
npm run build
npm run cli -- fixtures/ca-8h-12h-7th-day.json --summary
API_AUTH=off npm run server   # local use only; see Authentication
```

Tests that need Postgres or Redis are skipped unless `TEST_DATABASE_URL` and `TEST_REDIS_URL` point at throwaway ones; CI runs them all.

## Ways to Run

| | Entry point | Configured by |
| --- | --- | --- |
| **Server** | `npm start`, or the Docker image | Environment variables |
| **AWS Lambda** | `template.yaml` | The same variables, as stack parameters |
| **Module** | `import { PayrunService } from 'payroll-calc-engine'` | Constructor options |

Postgres and Redis are optional in all three. Without `DATABASE_URL` nothing is saved; see [Saved Pay Runs](#saved-pay-runs). Without `REDIS_URL` each process counts rate limits on its own.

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

With Postgres and Redis next to it:

```bash
API_AUTH=off docker compose -f docker-compose.yml -f docker-compose.storage.yml up --build
```

Once running (default `http://localhost:3000`):

- **Interactive Swagger UI:** `http://localhost:3000/docs`
- **OpenAPI 3.1 JSON Spec:** `http://localhost:3000/docs/json`

Every response includes `X-Engine-Version` and `X-Correlation-Id` traceability headers, and errors follow RFC 7807 (`application/problem+json` — `401` for a missing or unknown API key, `429` over the rate limit, `400` for schema validation errors with field paths, `422` for domain invariant violations).

### Run on AWS Lambda

`template.yaml` deploys the whole API as one function behind an API Gateway HTTP API. It needs the [AWS SAM CLI](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html) and `make`:

```bash
sam build
sam deploy --guided   # asks for ApiKeys, and optionally DatabaseUrl, RedisUrl and the VPC
```

- Run `npm run db:migrate` against the database first. The function does not create tables, and refuses to start without them.
- **`DatabaseUrl` ends up in the function's environment**, readable by anyone allowed to view its configuration. To keep it out of your deploy command, pass a reference such as `{{resolve:secretsmanager:payroll/db:SecretString:url}}`.
- Every busy instance holds one database connection. For heavy use, put RDS Proxy or PgBouncer in between.
- In a VPC, RDS and ElastiCache need security groups that let the function in. Use `?sslmode=verify-full` in `DatabaseUrl` and `rediss://` for ElastiCache with TLS.
- Lambda limits requests and responses to 6 MB, so send large batches in smaller parts.

### Import as a module

The package is not on npm. Install it from the repository, or from a tarball made with `npm pack`. It is ESM only and needs Node 22.12 or later.

```bash
npm install github:bjohnson1279/payroll-engine
```

```ts
import { CalculatePayrunUseCase, PayrunService, type PayrunHistory } from 'payroll-calc-engine';

// Calculation only: synchronous, no storage.
const statement = new CalculatePayrunUseCase().execute(input);

// With saved pay runs. The first argument keeps your customers apart.
const payroll = new PayrunService({ history });
await payroll.calculate('customer-1', input);
```

`history` is one of:

- **Nothing:** you supply `priorWorkweeks` yourself.
- **Your own storage:** implement `PayrunHistory` (`find`, `findByWorkweeks` and `update`).
- **The included Postgres storage,** on your own pool. It keeps to its own `payroll_engine` schema:

  ```ts
  import { migratePayrunHistory, PostgresPayrunHistory } from 'payroll-calc-engine/postgres';

  await migratePayrunHistory(pool);
  const history = new PostgresPayrunHistory(pool);
  ```

The module does not check the shape of its input as the API does. For data from outside, parse it first with `CalculatePayrunRequestSchema` from `payroll-calc-engine/schemas`. `payroll-calc-engine/http` has `buildServer`, to serve the API from your own process.

## Saved Pay Runs

With `DATABASE_URL` set, `POST /payruns/calculate` and `POST /payruns/batch` save the workweeks of each pay run, and later pay runs use them for bonuses and commissions earned in those weeks. `priorWorkweeks` can then be left out. `/payruns/preview` and `/payruns/diff` read saved weeks but save nothing.

```bash
DATABASE_URL=postgres://... npm run db:migrate   # once, and after upgrades
# or, from the image:
docker run --rm -e DATABASE_URL=postgres://... payroll-calc-engine node dist/src/infrastructure/migrateCli.js
```

- **Each client sees only its own pay runs**, by the client name of its API key. Renaming a client therefore loses sight of its history.
- **What was used is reported** in `loadedPriorWorkweeks`. A week given in `priorWorkweeks` wins over the saved one, which is also how to bring in weeks from before storage was turned on. A week that is not found is rejected with `422`. A week without any work is never saved, so give it as `workedMinutes: 0`.
- **A pay run is identified by employee and `timecardId`** (default `tc-<employeeId>-<startDate>`). Repeating it is safe and gives the same result; sending different entries replaces it.
- **Order matters.** A pay run whose weeks a later one used cannot be changed or deleted, and answers `409` with the names of the later ones. Delete those (`DELETE /employees/{employeeId}/payruns/{timecardId}`), correct the first, and calculate them again.
- **Also refused:** a second `timecardId` for the same employee's hours in an overlapping pay period (`409`), and a workweek split over two pay periods that leaves out `priorPeriodEntries` (`422`).
- Only hours and earnings per workweek are stored, not time entries or pay lines. This is **not** a payroll record for retention rules.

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
| `DATABASE_URL` | none | Postgres to save pay runs in |
| `REDIS_URL` | none | Redis to share rate limit counts in |
| `RATE_LIMIT_PER_MINUTE` | `120` | Requests per client per minute, over all its keys. `/payruns/batch` has its own limit of a tenth of this (12), because a full batch takes most of a second of CPU |

- **Rotate a key:** add a second entry with the same client name, restart, move the client over, then remove the old entry. **Revoke** by removing the entry and restarting.
- **Limits:** responses carry `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset`, and a `429` adds `Retry-After` in seconds.
- **Several instances, or Lambda:** set `REDIS_URL`, or clients get the limit once per instance. While Redis is unreachable, requests are let through uncounted and an error is logged.
- **Not covered:** `/health`, `/docs` and requests with bad keys are not rate limited. Use HTTPS, and put a proxy or firewall in front of a public server.
- Every client may use every endpoint, on its own saved pay runs. Request logs name the `client`.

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

Pass `bonuses` to pay a nondiscretionary bonus and the overtime it adds to the regular rate of every workweek it was earned in. Weeks before this pay run go in `priorWorkweeks`, copied from the `workweekHours` of the statements that covered them (or are filled in from [Saved Pay Runs](#saved-pay-runs)):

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

Without saved pay runs, store every statement's `workweekHours` yourself, and replace stored weeks with its `revisedPriorWorkweeks`: a true-up adds to a prior week's earnings and a credit uses up its holiday premium, so the next bonus starts from the right figures.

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

#### Salaried employees

Give `salary` instead of an hourly rate. `exemption` is always required, because it decides whether overtime is owed:

```json
{
  "payPeriod": { "startDate": "2026-07-06", "endDate": "2026-07-19" },
  "jurisdictionCode": "US-CA",
  "salary": {
    "annualMinor": 9000000,
    "payFrequency": "BIWEEKLY",
    "exemption": "EXECUTIVE",
    "employedFrom": "2026-07-08",
    "unpaidAbsences": [{ "date": "2026-07-17", "reason": "PERSONAL" }]
  },
  "entries": []
}
```

- **`"exemption": "NONE"`: earns overtime.** The salary is straight time for `weeklyMinutes` a week (default 2400, 40 hours). Its hourly equivalent prices overtime, holiday premiums, breaks and bonuses under the same rules as an hourly employee's. Worked hours the salary covers appear as `REGULAR` lines of $0.00.
- **Any other exemption: no overtime.** The salary must meet the jurisdiction's minimum (listed by `GET /rules`) or the pay run is rejected with `422`. Unpaid time needs a `reason` the law allows, generally in full days. **The engine does not check job duties**; deciding that an employee is exempt is up to you. Time entries are optional.
- Give the salary per pay period (`amountMinor`) or per year (`annualMinor`). The pay period must be a full one; use `employedFrom` and `employedThrough` for someone who starts or leaves within it.
- Paid leave needs no entry. A `PTO` or `UNWORKED_HOLIDAY` entry records the hours and pays nothing on top of the salary.
- Replace the minimum salary with `policyOverrides.exemptSalary`, or turn it off with `null`. Rules, sources and limits are in [COMPLIANCE_NOTES.md](./COMPLIANCE_NOTES.md), section 8.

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
