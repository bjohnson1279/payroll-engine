import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import fastifySwagger from '@fastify/swagger';
import fastifySwaggerUi from '@fastify/swagger-ui';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  CalculatePayrunUseCase,
  ENGINE_VERSION,
} from '../../application/CalculatePayrunUseCase.js';
import { registerAccessControl } from './accessControl.js';
import type { ApiKeys } from './apiKeys.js';
import { DEFAULT_RATE_LIMIT_PER_MINUTE } from './config.js';
import { httpErrorHandler } from './errorHandler.js';
import { registerV1Routes } from './routes.js';
import { CalculatePayrunRequestSchema } from './schemas.js';

export interface BuildServerOptions {
  /** Accepted API keys. 'off' lets anyone call the API, so it has to be asked for. */
  readonly auth: ApiKeys | 'off';
  readonly rateLimitPerMinute?: number;
  readonly logger?: FastifyServerOptions['logger'];
  readonly useCase?: CalculatePayrunUseCase;
}

export async function buildServer(
  options: BuildServerOptions,
): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ?? false,
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  // Attach X-Engine-Version and X-Correlation-Id on every request/response
  app.addHook('onRequest', async (request, reply) => {
    const incomingCorrelation = request.headers['x-correlation-id'];
    const correlationId =
      typeof incomingCorrelation === 'string' && incomingCorrelation.trim().length > 0
        ? incomingCorrelation.trim()
        : randomUUID();
    void reply.header('X-Correlation-Id', correlationId);
    void reply.header('X-Engine-Version', ENGINE_VERSION);
  });

  app.setErrorHandler(httpErrorHandler);

  await app.register(fastifySwagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'Payroll Engine API',
        description:
          'Stateless, deterministic, auditable hourly payroll and overtime calculation API with data-driven US jurisdiction policies.',
        version: ENGINE_VERSION,
      },
      components: {
        securitySchemes: {
          apiKey: { type: 'http', scheme: 'bearer', description: 'API key issued to the client.' },
        },
      },
      security: [{ apiKey: [] }],
      tags: [
        { name: 'System', description: 'Health and version metadata' },
        { name: 'Rules', description: 'Supported jurisdiction rule catalogs' },
        { name: 'Payruns', description: 'Single, batch, and retroactive diff payrun evaluations' },
      ],
    },
    transform: (transformObject) => {
      const transformed = jsonSchemaTransform(transformObject);
      if (
        transformed.url.endsWith('/payruns/batch') &&
        transformed.schema?.body &&
        typeof transformed.schema.body === 'object'
      ) {
        const body = transformed.schema.body as {
          properties?: { items?: { items?: unknown } };
        };
        if (body.properties?.items) {
          const itemSchema = z.toJSONSchema(CalculatePayrunRequestSchema, {
            unrepresentable: 'any',
          }) as Record<string, unknown>;
          delete itemSchema['$schema'];
          body.properties.items.items = itemSchema;
        }
      }
      return transformed;
    },
  });

  await app.register(fastifySwaggerUi, {
    routePrefix: '/docs',
    uiConfig: {
      docExpansion: 'list',
      deepLinking: true,
    },
  });

  const rateLimitPerMinute = options.rateLimitPerMinute ?? DEFAULT_RATE_LIMIT_PER_MINUTE;
  const useCase = options.useCase ?? new CalculatePayrunUseCase();

  await app.register(
    async (v1) => {
      await registerAccessControl(v1, options.auth, rateLimitPerMinute);
      registerV1Routes(v1, useCase, rateLimitPerMinute);
    },
    { prefix: '/api/v1' },
  );

  return app;
}
