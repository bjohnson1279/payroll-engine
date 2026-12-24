import fastifyRateLimit from '@fastify/rate-limit';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { findClient, type ApiKeys } from './apiKeys.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Client the API key belongs to; null on public routes and with authentication off. */
    client: string | null;
  }
  interface FastifyContextConfig {
    /** Skips the API key check. Every other route in the scope needs a key. */
    public?: boolean;
  }
}

export class UnauthorizedError extends Error {
  readonly statusCode = 401;
}

/** Requires an API key and applies the rate limit on every route added to `scope` afterwards. */
export async function registerAccessControl(
  scope: FastifyInstance,
  auth: ApiKeys | 'off',
  rateLimitPerMinute: number,
  redis?: Redis,
): Promise<void> {
  scope.decorateRequest('client', null);

  if (auth !== 'off') {
    scope.addHook('onRequest', async (request, reply) => {
      if (request.routeOptions.config.public) return;
      authenticate(auth, request, reply);
    });
  }

  // Runs after the hook above, so rejected keys do not count against any client.
  await scope.register(fastifyRateLimit, {
    max: rateLimitPerMinute,
    timeWindow: '1 minute',
    redis,
    nameSpace: 'payroll-engine:rate-limit:',
    // An unreachable Redis lets requests through uncounted rather than stopping payroll.
    skipOnError: true,
    keyGenerator: (request) => request.client ?? request.ip,
  });
}

function authenticate(keys: ApiKeys, request: FastifyRequest, reply: FastifyReply): void {
  const key = /^Bearer +(\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
  const client = key === undefined ? undefined : findClient(keys, key);
  if (client === undefined) {
    request.log.warn(
      {
        reason: key === undefined ? 'missing key' : 'unknown key',
        ip: request.ip,
        correlationId: reply.getHeader('x-correlation-id'),
      },
      'authentication failed',
    );
    void reply.header('WWW-Authenticate', 'Bearer');
    throw new UnauthorizedError(
      'A valid API key is required. Send it as "Authorization: Bearer <key>".',
    );
  }
  request.client = client;
  request.log = reply.log = request.log.child({ client });
}
