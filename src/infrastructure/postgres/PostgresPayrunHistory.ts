import type { Pool, PoolClient } from 'pg';
import type {
  EmployeeKey,
  PayrunHistory,
  PayrunHistoryWriter,
  PayrunRecord,
  SavedPayrun,
  SavedWorkweek,
} from '../../application/PayrunHistory.js';

interface PayrunRow {
  readonly timecard_id: string;
  readonly statement_id: string;
  readonly sequence: string;
  readonly period_start: string;
  readonly period_end: string;
  readonly currency: string;
  readonly workweeks: SavedWorkweek[];
}

// A pay run with no hours and no prior weeks has no workweek rows, hence the left join.
const SELECT_PAYRUNS = `
  SELECT p.timecard_id, p.statement_id, p.sequence, p.currency,
         p.period_start::text, p.period_end::text,
         coalesce(
           json_agg(json_build_object('week', w.hours, 'hasOwnHours', w.has_own_hours)
                    ORDER BY w.workweek_key) FILTER (WHERE w.workweek_key IS NOT NULL),
           '[]'
         ) AS workweeks
  FROM payroll_engine.payruns p
  LEFT JOIN payroll_engine.payrun_workweeks w USING (tenant, employee_id, timecard_id)
  WHERE p.tenant = $1 AND p.employee_id = $2`;

/** Keeps pay runs in the payroll_engine schema; create it with migratePayrunHistory. */
export class PostgresPayrunHistory implements PayrunHistory {
  constructor(private readonly pool: Pool) {}

  find(employee: EmployeeKey, timecardId: string): Promise<SavedPayrun | undefined> {
    return find(this.pool, employee, timecardId);
  }

  findByWorkweeks(
    employee: EmployeeKey,
    workweekKeys: readonly string[],
  ): Promise<readonly SavedPayrun[]> {
    return findByWorkweeks(this.pool, employee, workweekKeys);
  }

  async update<T>(
    employee: EmployeeKey,
    work: (history: PayrunHistoryWriter) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    let failure: Error | undefined;
    try {
      await client.query('BEGIN');
      // Locks the employee rather than rows, so that a first pay run is covered too.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        JSON.stringify(['payroll_engine', employee.tenant, employee.employeeId]),
      ]);
      const result = await work({
        find: (key, timecardId) => find(client, key, timecardId),
        findByWorkweeks: (key, workweekKeys) => findByWorkweeks(client, key, workweekKeys),
        save: (key, payrun) => save(client, key, payrun),
        delete: async (key, timecardId) => {
          await client.query(
            'DELETE FROM payroll_engine.payruns WHERE tenant = $1 AND employee_id = $2 AND timecard_id = $3',
            [key.tenant, key.employeeId, timecardId],
          );
        },
      });
      await client.query('COMMIT');
      return result;
    } catch (error) {
      // A rejected pay run is routine, so keep the connection unless it cannot roll back.
      await client.query('ROLLBACK').catch((rollbackError: Error) => {
        failure = rollbackError;
      });
      throw error;
    } finally {
      client.release(failure);
    }
  }
}

async function find(
  db: Pool | PoolClient,
  { tenant, employeeId }: EmployeeKey,
  timecardId: string,
): Promise<SavedPayrun | undefined> {
  const { rows } = await db.query<PayrunRow>(
    `${SELECT_PAYRUNS} AND p.timecard_id = $3
     GROUP BY p.tenant, p.employee_id, p.timecard_id`,
    [tenant, employeeId, timecardId],
  );
  return rows[0] && toPayrun(rows[0]);
}

async function findByWorkweeks(
  db: Pool | PoolClient,
  { tenant, employeeId }: EmployeeKey,
  workweekKeys: readonly string[],
): Promise<readonly SavedPayrun[]> {
  if (workweekKeys.length === 0) return [];
  const { rows } = await db.query<PayrunRow>(
    `${SELECT_PAYRUNS} AND p.timecard_id IN (
       SELECT timecard_id FROM payroll_engine.payrun_workweeks
       WHERE tenant = $1 AND employee_id = $2 AND workweek_key = ANY($3::date[])
     )
     GROUP BY p.tenant, p.employee_id, p.timecard_id`,
    [tenant, employeeId, workweekKeys],
  );
  return rows.map(toPayrun);
}

async function save(
  db: PoolClient,
  { tenant, employeeId }: EmployeeKey,
  payrun: PayrunRecord,
): Promise<void> {
  const key = [tenant, employeeId, payrun.timecardId];
  await db.query(
    `INSERT INTO payroll_engine.payruns
       (tenant, employee_id, timecard_id, statement_id, period_start, period_end, currency)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (tenant, employee_id, timecard_id) DO UPDATE SET
       statement_id = excluded.statement_id,
       period_start = excluded.period_start,
       period_end = excluded.period_end,
       currency = excluded.currency,
       saved_at = now()`,
    [...key, payrun.statementId, payrun.payPeriod.startDate, payrun.payPeriod.endDate, payrun.currency],
  );
  await db.query(
    'DELETE FROM payroll_engine.payrun_workweeks WHERE tenant = $1 AND employee_id = $2 AND timecard_id = $3',
    key,
  );
  await db.query(
    `INSERT INTO payroll_engine.payrun_workweeks
       (tenant, employee_id, timecard_id, workweek_key, has_own_hours, hours)
     SELECT $1, $2, $3, (w->'week'->>'workweekKey')::date, (w->>'hasOwnHours')::boolean, w->'week'
     FROM jsonb_array_elements($4::jsonb) AS w`,
    [...key, JSON.stringify(payrun.workweeks)],
  );
}

function toPayrun(row: PayrunRow): SavedPayrun {
  return {
    timecardId: row.timecard_id,
    statementId: row.statement_id,
    sequence: Number(row.sequence),
    payPeriod: { startDate: row.period_start, endDate: row.period_end },
    currency: row.currency,
    workweeks: row.workweeks,
  };
}
