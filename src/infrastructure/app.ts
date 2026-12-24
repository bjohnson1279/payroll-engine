import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import pg from 'pg';
import { loadServerConfig } from './http/config.js';
import { buildServer } from './http/server.js';
import { assertMigrated, PostgresPayrunHistory } from './postgres/index.js';

/** Builds the API from environment variables, the same way for the server and for Lambda. */
export async function createApp(
  env: Readonly<Record<string, string | undefined>>,
): Promise<FastifyInstance> {
  const config = loadServerConfig(env);

  const pool = config.databaseUrl
    ? new pg.Pool({
        connectionString: config.databaseUrl,
        connectionTimeoutMillis: 5_000,
        // Not statement_timeout, which connection poolers such as PgBouncer refuse.
        query_timeout: 10_000,
      })
    : undefined;
  // Fails fast, because a request waits for this before it is let through.
  const redis = config.redisUrl
    ? new Redis(config.redisUrl, {
        connectTimeout: 1_000,
        commandTimeout: 500,
        maxRetriesPerRequest: 1,
      })
    : undefined;
  const close = async (): Promise<void> => {
    redis?.disconnect();
    await pool?.end();
  };

  try {
    const app = await buildServer({
      ...config,
      logger: true,
      history: pool && new PostgresPayrunHistory(pool),
      redis,
    });
    app.addHook('onClose', close);
    // Without listeners, a dropped idle connection would end the process.
    pool?.on('error', (error) => app.log.error(error, 'idle database connection failed'));
    redis?.on('error', (error) => app.log.error(error, 'Redis connection failed'));

    if (config.auth === 'off') {
      app.log.warn('API_AUTH is off: anyone who can reach this API can use it');
    }
    if (pool) await assertMigrated(pool);
    return app;
  } catch (error) {
    await close();
    throw error;
  }
}
