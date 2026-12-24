import pg from 'pg';
import { migratePayrunHistory } from './postgres/index.js';

const connectionString = process.env['DATABASE_URL'];
if (!connectionString) {
  console.error('Set DATABASE_URL to the Postgres database to create the tables in.');
  process.exit(1);
}

const pool = new pg.Pool({ connectionString, max: 1, connectionTimeoutMillis: 10_000 });
try {
  const applied = await migratePayrunHistory(pool);
  console.log(applied > 0 ? `Applied ${applied} migration(s).` : 'Already up to date.');
} catch (error) {
  console.error('Migration failed:', (error as Error).message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
