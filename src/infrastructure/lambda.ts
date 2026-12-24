import awsLambdaFastify from '@fastify/aws-lambda';
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2, Context } from 'aws-lambda';
import { createApp } from './app.js';

type Proxy = (
  event: APIGatewayProxyEventV2,
  context: Context,
) => Promise<APIGatewayProxyStructuredResultV2>;

let proxy: Promise<Proxy> | undefined;

async function createProxy(): Promise<Proxy> {
  const app = await createApp(process.env);
  if (!process.env['REDIS_URL']) {
    app.log.warn('REDIS_URL is not set: each Lambda instance counts the rate limit on its own');
  }
  const handle = awsLambdaFastify<APIGatewayProxyEventV2>(app, { decorateRequest: false });
  await app.ready();
  return (event, context) => {
    // Open database and Redis connections must not hold the response back.
    context.callbackWaitsForEmptyEventLoop = false;
    return handle(event, context);
  };
}

/** AWS Lambda entry point, for an API Gateway HTTP API or a function URL. */
export async function handler(
  event: APIGatewayProxyEventV2,
  context: Context,
): Promise<APIGatewayProxyStructuredResultV2> {
  proxy ??= createProxy().catch((error: unknown) => {
    // Start over on the next request, in case the database was only briefly unreachable.
    proxy = undefined;
    throw error;
  });
  return (await proxy)(event, context);
}
