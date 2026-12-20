import { buildServer } from './server.js';

async function main(): Promise<void> {
  const port = Number(process.env['PORT'] ?? 3000);
  const host = process.env['HOST'] ?? '0.0.0.0';

  const app = await buildServer({ logger: true });

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, 'Shutting down payroll-engine HTTP server');
    await app.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ port, host });
  app.log.info(`Payroll Engine API listening at http://${host}:${port} (Swagger UI: /docs)`);
}

main().catch((err) => {
  console.error('Failed to start payroll-engine HTTP server:', err);
  process.exit(1);
});
