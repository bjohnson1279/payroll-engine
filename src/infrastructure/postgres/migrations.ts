import type { Pool } from 'pg';

/** Applied in order, once each. Never edit one that has been released; add another. */
const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE payroll_engine.payruns (
    tenant text NOT NULL,
    employee_id text NOT NULL,
    timecard_id text NOT NULL,
    sequence bigint GENERATED ALWAYS AS IDENTITY,
    statement_id text NOT NULL,
    period_start date NOT NULL,
    period_end date NOT NULL,
    currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    saved_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant, employee_id, timecard_id),
    CHECK (period_start <= period_end)
  );

  CREATE TABLE payroll_engine.payrun_workweeks (
    tenant text NOT NULL,
    employee_id text NOT NULL,
    workweek_key date NOT NULL,
    timecard_id text NOT NULL,
    has_own_hours boolean NOT NULL,
    -- The engine's WorkweekHours, kept whole so that it comes back exactly as it was calculated.
    hours jsonb NOT NULL CHECK (jsonb_typeof(hours) = 'object'),
    PRIMARY KEY (tenant, employee_id, workweek_key, timecard_id),
    FOREIGN KEY (tenant, employee_id, timecard_id)
      REFERENCES payroll_engine.payruns ON DELETE CASCADE
  );

  CREATE INDEX payrun_workweeks_by_payrun
    ON payroll_engine.payrun_workweeks (tenant, employee_id, timecard_id);
  `,
];

/** Creates or updates the payroll_engine schema. Safe to run again, or from two places at once. */
export async function migratePayrunHistory(pool: Pool): Promise<number> {
  const client = await pool.connect();
  let failure: Error | undefined;
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('payroll_engine:migrate', 0))");
    await client.query('CREATE SCHEMA IF NOT EXISTS payroll_engine');
    await client.query(
      `CREATE TABLE IF NOT EXISTS payroll_engine.migrations (
         version integer PRIMARY KEY,
         applied_at timestamptz NOT NULL DEFAULT now()
       )`,
    );
    const { rows } = await client.query<{ version: number }>(
      'SELECT coalesce(max(version), 0) AS version FROM payroll_engine.migrations',
    );
    const current = rows[0]!.version;
    for (let version = current + 1; version <= MIGRATIONS.length; version++) {
      await client.query(MIGRATIONS[version - 1]!);
      await client.query('INSERT INTO payroll_engine.migrations (version) VALUES ($1)', [version]);
    }
    await client.query('COMMIT');
    return Math.max(0, MIGRATIONS.length - current);
  } catch (error) {
    failure = error as Error;
    throw error;
  } finally {
    // Dropping the connection after a failure also rolls the transaction back.
    client.release(failure);
  }
}

/** Throws if the tables are missing or older than this version of the engine needs. */
export async function assertMigrated(pool: Pool): Promise<void> {
  const { rows } = await pool.query<{ found: boolean }>(
    "SELECT to_regclass('payroll_engine.migrations') IS NOT NULL AS found",
  );
  const version = rows[0]!.found
    ? (
        await pool.query<{ version: number }>(
          'SELECT coalesce(max(version), 0) AS version FROM payroll_engine.migrations',
        )
      ).rows[0]!.version
    : 0;
  if (version < MIGRATIONS.length) {
    throw new Error(
      `The database is at payroll_engine version ${version}, but version ${MIGRATIONS.length} is needed. Run "npm run db:migrate".`,
    );
  }
}
