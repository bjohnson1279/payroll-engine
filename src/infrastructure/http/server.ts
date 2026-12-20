import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifySwagger from '@fastify/swagger';
import fastifySwaggerUi from '@fastify/swagger-ui';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod';
import {
  CalculatePayrunUseCase,
  ENGINE_VERSION,
} from '../../application/CalculatePayrunUseCase.js';
import { httpErrorHandler } from './errorHandler.js';
import { registerV1Routes } from './routes.js';

export interface BuildServerOptions {
  readonly logger?: boolean;
  readonly useCase?: CalculatePayrunUseCase;
}

export async function buildServer(
  options: BuildServerOptions = {},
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
      tags: [
        { name: 'System', description: 'Health and version metadata' },
        { name: 'Rules', description: 'Supported jurisdiction rule catalogs' },
        { name: 'Payruns', description: 'Single, batch, and retroactive diff payrun evaluations' },
      ],
    },
    transform: jsonSchemaTransform,
  });

  await app.register(fastifySwaggerUi, {
    routePrefix: '/docs',
    uiConfig: {
      docExpansion: 'list',
      deepLinking: true,
    },
  });

  const useCase = options.useCase ?? new CalculatePayrunUseCase();

  await app.register(
    async (v1) => {
      registerV1Routes(v1, useCase);
    },
    { prefix: '/api/v1' },
  );

  return app;
}
