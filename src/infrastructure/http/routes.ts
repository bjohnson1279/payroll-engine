import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  ENGINE_VERSION,
  RULE_VERSIONS,
  type CalculatePayrunInput,
  type PayrunCalculationOutput,
} from '../../application/CalculatePayrunUseCase.js';
import {
  CalculationError,
  PayrunConflictError,
  type PayrunService,
} from '../../application/PayrunService.js';
import { DomainValidationError, type CategoryTotal } from '../../domain/index.js';
import { batchLimitPerMinute } from './config.js';
import { z } from 'zod';
import { formatZodIssues, NotFoundError } from './errorHandler.js';
import {
  BatchPayrunRequestSchema,
  BatchPayrunResponseSchema,
  CalculatePayrunRequestSchema,
  DiffPayrunRequestSchema,
  DiffPayrunResponseSchema,
  HealthResponseSchema,
  PayrunCalculationResponseSchema,
  ProblemDetailsSchema,
  RulesResponseSchema,
} from './schemas.js';

/** Responses of every route that needs an API key. */
const ACCESS_ERRORS = { 401: ProblemDetailsSchema, 429: ProblemDetailsSchema };

export function registerV1Routes(
  app: FastifyInstance,
  service: PayrunService,
  rateLimitPerMinute: number,
): void {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.get(
    '/health',
    {
      config: { public: true, rateLimit: false },
      schema: {
        security: [],
        tags: ['System'],
        summary: 'Health check and engine/rule version metadata',
        response: {
          200: HealthResponseSchema,
        },
      },
    },
    async () => {
      return {
        status: 'ok' as const,
        engineVersion: ENGINE_VERSION,
        ruleVersions: { ...RULE_VERSIONS },
      };
    },
  );

  typedApp.get(
    '/rules',
    {
      schema: {
        tags: ['Rules'],
        summary: 'List supported jurisdiction profiles and configurable thresholds',
        response: {
          200: RulesResponseSchema,
          ...ACCESS_ERRORS,
        },
      },
    },
    async () => {
      return {
        engineVersion: ENGINE_VERSION,
        rules: [...service.listRules()].map((rule) => ({
          ...rule,
          dailyOvertimeTiers: [...rule.dailyOvertimeTiers],
          consecutiveDayRule: rule.consecutiveDayRule
            ? {
                ...rule.consecutiveDayRule,
                tiers: [...rule.consecutiveDayRule.tiers],
              }
            : undefined,
          minimumWage: rule.minimumWage
            ? { ...rule.minimumWage, schedule: [...rule.minimumWage.schedule] }
            : undefined,
          exemptSalary: rule.exemptSalary
            ? {
                ...rule.exemptSalary,
                schedule: [...rule.exemptSalary.schedule],
                computerSchedule: rule.exemptSalary.computerSchedule && [...rule.exemptSalary.computerSchedule],
                notRequiredFor: rule.exemptSalary.notRequiredFor && [...rule.exemptSalary.notRequiredFor],
              }
            : undefined,
          localMinimumWages: rule.localMinimumWages.map((local) => ({
            ...local,
            tiers: local.tiers.map((tier) => ({ ...tier, schedule: [...tier.schedule] })),
            tipCredit: local.tipCredit
              ? { ...local.tipCredit, schedule: [...local.tipCredit.schedule] }
              : undefined,
          })),
          shiftPremiums: rule.shiftPremiums
            ? {
                ...rule.shiftPremiums,
                mealPeriod: rule.shiftPremiums.mealPeriod
                  ? {
                      ...rule.shiftPremiums.mealPeriod,
                      periods: [...rule.shiftPremiums.mealPeriod.periods],
                    }
                  : undefined,
              }
            : undefined,
        })),
      };
    },
  );

  typedApp.post(
    '/payruns/calculate',
    {
      schema: {
        tags: ['Payruns'],
        summary: 'Calculate a single employee payrun with itemized PayLedger and AuditEntry trail, and save it if the server keeps history',
        body: CalculatePayrunRequestSchema,
        response: {
          200: PayrunCalculationResponseSchema,
          400: ProblemDetailsSchema,
          409: ProblemDetailsSchema,
          422: ProblemDetailsSchema,
          ...ACCESS_ERRORS,
        },
      },
    },
    async (request) => {
      const result = await service.calculate(
        tenantOf(request),
        request.body as CalculatePayrunInput,
      );
      return toMutablePayrunResponse(result);
    },
  );

  typedApp.post(
    '/payruns/preview',
    {
      schema: {
        tags: ['Payruns'],
        summary: 'Payrun preview that is never saved, returning itemized PayLines, PayLedger, and AuditEntry trail',
        body: CalculatePayrunRequestSchema,
        response: {
          200: PayrunCalculationResponseSchema,
          400: ProblemDetailsSchema,
          422: ProblemDetailsSchema,
          ...ACCESS_ERRORS,
        },
      },
    },
    async (request) => {
      const result = await service.preview(
        tenantOf(request),
        request.body as CalculatePayrunInput,
      );
      return toMutablePayrunResponse(result);
    },
  );

  typedApp.post(
    '/payruns/batch',
    {
      config: { rateLimit: { max: batchLimitPerMinute(rateLimitPerMinute) } },
      schema: {
        tags: ['Payruns'],
        summary:
          'Calculate a batch of employee timecards with per-record error isolation and aggregate summary',
        body: BatchPayrunRequestSchema,
        response: {
          200: BatchPayrunResponseSchema,
          400: ProblemDetailsSchema,
          ...ACCESS_ERRORS,
        },
      },
    },
    async (request) => {
      const results: Array<{
        index: number;
        employeeId: string;
        status: 'ok' | 'error';
        result?: ReturnType<typeof toMutablePayrunResponse>;
        error?: {
          code: string;
          message: string;
          errors?: Array<{ path: string; message: string; code?: string }>;
        };
      }> = [];

      let succeededCount = 0;
      let failedCount = 0;
      let totalGrossPayMinor = 0;
      let totalWorkedMinutes = 0;
      let totalUnworkedHolidayMinutes = 0;
      let totalPtoMinutes = 0;
      const aggregateCategories: Record<string, { minutes: number; amountMinor: number }> = {};

      for (let i = 0; i < request.body.items.length; i++) {
        const rawItem = request.body.items[i]!;
        const fallbackEmployeeId =
          typeof rawItem['employeeId'] === 'string' && rawItem['employeeId'].length > 0
            ? rawItem['employeeId']
            : `unknown-${i}`;

        const parsed = CalculatePayrunRequestSchema.safeParse(rawItem);
        if (!parsed.success) {
          failedCount += 1;
          results.push({
            index: i,
            employeeId: fallbackEmployeeId,
            status: 'error',
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Item failed schema validation.',
              errors: formatZodIssues(parsed.error),
            },
          });
          continue;
        }

        try {
          const output = await service.calculate(
            tenantOf(request),
            parsed.data as CalculatePayrunInput,
          );
          succeededCount += 1;
          totalGrossPayMinor += output.grossPay.minorUnits;
          totalWorkedMinutes += output.totalWorkedMinutes;
          totalUnworkedHolidayMinutes += output.totalUnworkedHolidayMinutes;
          totalPtoMinutes += output.totalPtoMinutes;

          for (const [cat, total] of Object.entries(output.totalsByCategory)) {
            const existing = aggregateCategories[cat];
            if (existing) {
              existing.minutes += total.minutes;
              existing.amountMinor += total.amountMinor;
            } else {
              aggregateCategories[cat] = {
                minutes: total.minutes,
                amountMinor: total.amountMinor,
              };
            }
          }

          results.push({
            index: i,
            employeeId: output.employeeId,
            status: 'ok',
            result: toMutablePayrunResponse(output),
          });
        } catch (err) {
          const code = itemErrorCode(err);
          if (!code) throw err;
          failedCount += 1;
          results.push({
            index: i,
            employeeId: parsed.data.employeeId,
            status: 'error',
            error: {
              code,
              message: (err as Error).message,
            },
          });
        }
      }

      const totalsByCategory: Record<string, CategoryTotal> = {};
      for (const key of Object.keys(aggregateCategories).sort()) {
        totalsByCategory[key] = aggregateCategories[key]!;
      }

      return {
        results,
        summary: {
          totalCount: request.body.items.length,
          succeededCount,
          failedCount,
          totalGrossPayMinor,
          totalWorkedMinutes,
          totalUnworkedHolidayMinutes,
          totalPtoMinutes,
          totalsByCategory,
        },
      };
    },
  );

  typedApp.post(
    '/payruns/diff',
    {
      schema: {
        tags: ['Payruns'],
        summary: 'Compute deterministic hour/cent deltas between two payrun payloads',
        body: DiffPayrunRequestSchema,
        response: {
          200: DiffPayrunResponseSchema,
          400: ProblemDetailsSchema,
          422: ProblemDetailsSchema,
          ...ACCESS_ERRORS,
        },
      },
    },
    async (request) => {
      const diff = await service.diff(
        tenantOf(request),
        request.body.previousPayload as CalculatePayrunInput,
        request.body.updatedPayload as CalculatePayrunInput,
      );
      return {
        ...diff,
        bucketDeltas: [...diff.bucketDeltas],
        policyDecisionDiff: [...diff.policyDecisionDiff],
      };
    },
  );

  if (service.keepsHistory) {
    typedApp.delete(
      '/employees/:employeeId/payruns/:timecardId',
      {
        schema: {
          tags: ['Payruns'],
          summary: 'Delete a saved payrun, so that an earlier one it was built on can be corrected',
          params: z.object({ employeeId: z.string().min(1), timecardId: z.string().min(1) }),
          response: {
            204: z.null(),
            404: ProblemDetailsSchema,
            409: ProblemDetailsSchema,
            ...ACCESS_ERRORS,
          },
        },
      },
      async (request, reply) => {
        const { employeeId, timecardId } = request.params;
        if (!(await service.remove(tenantOf(request), employeeId, timecardId))) {
          throw new NotFoundError(`No saved payrun "${timecardId}" for employee "${employeeId}".`);
        }
        return reply.status(204).send(null);
      },
    );
  }
}

/** Each client sees only its own pay runs. No client name can contain parentheses. */
function tenantOf(request: FastifyRequest): string {
  return request.client ?? '(no authentication)';
}

/** Undefined for failures that are not about the item, such as an unreachable database. */
function itemErrorCode(error: unknown): string | undefined {
  if (error instanceof DomainValidationError) return 'DOMAIN_VALIDATION_ERROR';
  if (error instanceof PayrunConflictError) return 'PAYRUN_CONFLICT';
  if (error instanceof CalculationError) return 'CALCULATION_ERROR';
  return undefined;
}

function toMutablePayrunResponse(output: PayrunCalculationOutput) {
  return {
    ...output,
    totalsByCategory: { ...output.totalsByCategory },
    ledger: {
      ...output.ledger,
      entries: [...output.ledger.entries],
    },
    lines: [...output.lines],
    workweekHours: output.workweekHours.map((w) => ({ ...w, overtime: [...w.overtime] })),
    revisedPriorWorkweeks: output.revisedPriorWorkweeks.map((w) => ({ ...w, overtime: [...w.overtime] })),
    loadedPriorWorkweeks: output.loadedPriorWorkweeks?.map((w) => ({ ...w, overtime: [...w.overtime] })),
    auditTrail: output.auditTrail.map((entry) => ({
      ...entry,
      metadata: entry.metadata ? { ...entry.metadata } : undefined,
    })),
  };
}
