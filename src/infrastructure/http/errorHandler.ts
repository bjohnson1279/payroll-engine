import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { PayrunConflictError } from '../../application/PayrunService.js';
import { DomainValidationError } from '../../domain/index.js';

export class NotFoundError extends Error {
  readonly statusCode = 404;
}

export interface ProblemFieldError {
  readonly path: string;
  readonly message: string;
  readonly code?: string;
}

export interface ProblemDetails {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly detail: string;
  readonly instance: string;
  readonly correlationId: string;
  readonly errors?: readonly ProblemFieldError[];
}

const NAMED_PROBLEMS: Readonly<Record<number, { type: string; title: string }>> = {
  401: { type: 'https://payroll-engine.dev/problems/unauthorized', title: 'Unauthorized' },
  404: { type: 'https://payroll-engine.dev/problems/not-found', title: 'Not Found' },
  429: {
    type: 'https://payroll-engine.dev/problems/rate-limit-exceeded',
    title: 'Too Many Requests',
  },
};

export function formatZodIssues(err: ZodError): ProblemFieldError[] {
  return err.issues.map((issue) => ({
    path: issue.path.length > 0 ? issue.path.map(String).join('.') : '$',
    message: issue.message,
    code: issue.code,
  }));
}

function extractFastifyValidationErrors(error: FastifyError): ProblemFieldError[] {
  if (!Array.isArray(error.validation)) return [];
  return error.validation.map((v) => {
    const rawPath =
      (v as { instancePath?: string }).instancePath?.replace(/^\//, '').replace(/\//g, '.') ??
      '';
    const missingProp = (v as { params?: { missingProperty?: string } }).params?.missingProperty;
    const path = rawPath || missingProp || '$';
    return {
      path,
      message: v.message ?? 'Invalid value',
      code: (v as { keyword?: string }).keyword,
    };
  });
}

export function httpErrorHandler(
  error: FastifyError | Error,
  request: FastifyRequest,
  reply: FastifyReply,
): void {
  const correlationId = String(reply.getHeader('x-correlation-id') ?? request.id);
  const instance = request.url;

  if (error instanceof ZodError) {
    const problem: ProblemDetails = {
      type: 'https://payroll-engine.dev/problems/validation-error',
      title: 'Request Validation Failed',
      status: 400,
      detail: 'One or more request fields failed schema validation.',
      instance,
      correlationId,
      errors: formatZodIssues(error),
    };
    void reply.status(400).type('application/problem+json').send(problem);
    return;
  }

  const fastifyErr = error as FastifyError;
  if (fastifyErr.code === 'FST_ERR_VALIDATION' || Array.isArray(fastifyErr.validation)) {
    const cause = (error as { cause?: unknown }).cause;
    const fieldErrors =
      cause instanceof ZodError
        ? formatZodIssues(cause)
        : extractFastifyValidationErrors(fastifyErr);

    const problem: ProblemDetails = {
      type: 'https://payroll-engine.dev/problems/validation-error',
      title: 'Request Validation Failed',
      status: 400,
      detail: 'One or more request fields failed schema validation.',
      instance,
      correlationId,
      errors: fieldErrors.length > 0 ? fieldErrors : [{ path: '$', message: error.message }],
    };
    void reply.status(400).type('application/problem+json').send(problem);
    return;
  }

  if (error instanceof DomainValidationError) {
    const problem: ProblemDetails = {
      type: 'https://payroll-engine.dev/problems/domain-invariant-violation',
      title: 'Domain Invariant Violation',
      status: 422,
      detail: error.message,
      instance,
      correlationId,
    };
    void reply.status(422).type('application/problem+json').send(problem);
    return;
  }

  if (error instanceof PayrunConflictError) {
    const problem: ProblemDetails = {
      type: 'https://payroll-engine.dev/problems/payrun-conflict',
      title: 'Conflict With Saved Payruns',
      status: 409,
      detail: error.message,
      instance,
      correlationId,
    };
    void reply.status(409).type('application/problem+json').send(problem);
    return;
  }

  const statusCode =
    typeof fastifyErr.statusCode === 'number' && fastifyErr.statusCode >= 400
      ? fastifyErr.statusCode
      : 500;

  if (statusCode >= 500) {
    request.log.error(error);
  }

  const problem: ProblemDetails = {
    type:
      statusCode >= 500
        ? 'https://payroll-engine.dev/problems/internal-error'
        : 'https://payroll-engine.dev/problems/request-error',
    title: statusCode >= 500 ? 'Internal Server Error' : 'Bad Request',
    ...NAMED_PROBLEMS[statusCode],
    status: statusCode,
    detail: statusCode >= 500 ? 'An unexpected error occurred.' : error.message,
    instance,
    correlationId,
  };
  void reply.status(statusCode).type('application/problem+json').send(problem);
}
