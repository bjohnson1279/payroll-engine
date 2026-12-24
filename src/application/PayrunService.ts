import { isDeepStrictEqual } from 'node:util';
import { DomainValidationError } from '../domain/index.js';
import {
  CalculatePayrunUseCase,
  serializeWorkweekHours,
  timecardIdOf,
  type CalculatePayrunInput,
  type PayrunCalculationOutput,
  type PayrunDiffOutput,
  type RuleCatalogEntry,
  type SerializableWorkweekHours,
} from './CalculatePayrunUseCase.js';
import type {
  EmployeeKey,
  PayrunHistory,
  PayrunHistoryReader,
  PayrunRecord,
  SavedPayrun,
  SavedWorkweek,
} from './PayrunHistory.js';

/** The pay run does not fit the ones already saved. */
export class PayrunConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PayrunConflictError';
  }
}

/** The engine failed in a way that is not the input's fault. */
export class CalculationError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = 'CalculationError';
  }
}

export interface PayrunServiceOptions {
  /** Without one, nothing is remembered and callers supply every prior workweek themselves. */
  readonly history?: PayrunHistory;
  readonly useCase?: CalculatePayrunUseCase;
}

/**
 * Calculates pay runs and, given a history, saves their workweeks and fills in the
 * priorWorkweeks that later bonuses and commissions need.
 */
export class PayrunService {
  private readonly history: PayrunHistory | undefined;
  private readonly useCase: CalculatePayrunUseCase;

  constructor(options: PayrunServiceOptions = {}) {
    this.history = options.history;
    this.useCase = options.useCase ?? new CalculatePayrunUseCase();
  }

  get keepsHistory(): boolean {
    return this.history !== undefined;
  }

  listRules(): readonly RuleCatalogEntry[] {
    return this.useCase.listRules();
  }

  /** Calculates without saving. */
  async preview(tenant: string, input: CalculatePayrunInput): Promise<PayrunCalculationOutput> {
    return this.compute(await this.withStoredWeeks(this.history, tenant, input));
  }

  /**
   * Calculates and saves. Repeating a pay run gives the same result: it starts from the weeks
   * as they stood before it, not from its own changes to them.
   */
  async calculate(tenant: string, input: CalculatePayrunInput): Promise<PayrunCalculationOutput> {
    if (!this.history) return this.compute({ input });
    const employee = { tenant, employeeId: input.employeeId };

    return this.history.update(employee, async (history) => {
      const filled = await this.withStoredWeeks(history, tenant, input);
      const output = this.compute(filled);
      const record = recordOf(filled.input, output);
      const existing = await history.find(employee, record.timecardId);
      if (existing && isSame(existing, record)) return output;

      const keys = new Set([...weekKeysOf(record), ...(existing ? weekKeysOf(existing) : [])]);
      const others = (await history.findByWorkweeks(employee, [...keys])).filter(
        (p) => p.timecardId !== record.timecardId,
      );
      assertFits(record, existing, others);
      await history.save(employee, record);
      return output;
    });
  }

  async diff(
    tenant: string,
    previousPayload: CalculatePayrunInput,
    updatedPayload: CalculatePayrunInput,
  ): Promise<PayrunDiffOutput> {
    const before = await this.withStoredWeeks(this.history, tenant, previousPayload);
    const after = await this.withStoredWeeks(this.history, tenant, updatedPayload);
    return this.useCase.executeDiff(before.input, after.input);
  }

  /** Forgets a saved pay run. Returns false if there is none. */
  async remove(tenant: string, employeeId: string, timecardId: string): Promise<boolean> {
    if (!this.history) return false;
    const employee = { tenant, employeeId };
    return this.history.update(employee, async (history) => {
      const existing = await history.find(employee, timecardId);
      if (!existing) return false;
      const later = (await history.findByWorkweeks(employee, weekKeysOf(existing))).filter((p) =>
        isBefore(existing, p),
      );
      if (later.length > 0) throw builtOnError(timecardId, later);
      await history.delete(employee, timecardId);
      return true;
    });
  }

  private async withStoredWeeks(
    history: PayrunHistoryReader | undefined,
    tenant: string,
    input: CalculatePayrunInput,
  ): Promise<FilledInput> {
    if (!history) return { input };
    const missing = this.useCase.missingPriorWorkweeks(input);
    if (missing.length === 0) return { input, loaded: [] };

    const employee = { tenant, employeeId: input.employeeId };
    const timecardId = timecardIdOf(input);
    const existing = await history.find(employee, timecardId);
    const position = {
      payPeriod: input.payPeriod,
      sequence: existing?.sequence ?? Number.POSITIVE_INFINITY,
    };
    const earlier = (await history.findByWorkweeks(employee, missing))
      .filter((p) => p.timecardId !== timecardId && isBefore(p, position))
      .sort((a, b) => (isBefore(a, b) ? 1 : -1));

    const loaded: SerializableWorkweekHours[] = [];
    for (const key of missing) {
      // Left out when not found: the engine then says which week the caller has to supply.
      const latest = earlier.find((p) => weekOf(p, key));
      if (!latest) continue;
      const currency = (input.currency ?? 'USD').toUpperCase();
      if (latest.currency !== currency) {
        throw new DomainValidationError(
          `Workweek ${key} was saved in ${latest.currency} by "${latest.timecardId}", but this pay run is in ${currency}`,
        );
      }
      loaded.push(serializeWorkweekHours(weekOf(latest, key)!.week));
    }
    return {
      input: { ...input, priorWorkweeks: [...(input.priorWorkweeks ?? []), ...loaded] },
      loaded,
    };
  }

  private compute({ input, loaded }: FilledInput): PayrunCalculationOutput {
    try {
      const output = this.useCase.execute(input);
      return loaded ? { ...output, loadedPriorWorkweeks: loaded } : output;
    } catch (error) {
      throw error instanceof DomainValidationError ? error : new CalculationError(error);
    }
  }
}

interface FilledInput {
  readonly input: CalculatePayrunInput;
  readonly loaded?: readonly SerializableWorkweekHours[];
}

type Position = Pick<SavedPayrun, 'payPeriod' | 'sequence'>;

/** Pay runs follow each other by the end of their pay period, then by when they were first saved. */
function isBefore(a: Position, b: Position): boolean {
  if (a.payPeriod.endDate !== b.payPeriod.endDate) return a.payPeriod.endDate < b.payPeriod.endDate;
  return a.sequence < b.sequence;
}

function overlaps(a: Pick<PayrunRecord, 'payPeriod'>, b: Pick<PayrunRecord, 'payPeriod'>): boolean {
  return (
    a.payPeriod.startDate <= b.payPeriod.endDate && b.payPeriod.startDate <= a.payPeriod.endDate
  );
}

function weekKeysOf(payrun: PayrunRecord): string[] {
  return payrun.workweeks.map((w) => w.week.workweekKey);
}

function weekOf(payrun: PayrunRecord, key: string): SavedWorkweek | undefined {
  return payrun.workweeks.find((w) => w.week.workweekKey === key);
}

/** Every prior week is recorded, also when unchanged, because the pay run depends on it. */
function recordOf(input: CalculatePayrunInput, output: PayrunCalculationOutput): PayrunRecord {
  const prior = new Map((input.priorWorkweeks ?? []).map((w) => [w.workweekKey, serializeWorkweekHours(w)]));
  for (const week of output.revisedPriorWorkweeks) prior.set(week.workweekKey, week);
  return {
    timecardId: output.timecardId,
    statementId: output.statementId,
    payPeriod: { startDate: output.payPeriod.startDate, endDate: output.payPeriod.endDate },
    currency: output.currency,
    workweeks: [
      ...output.workweekHours.map((week) => ({ week, hasOwnHours: true })),
      ...[...prior.values()].map((week) => ({ week, hasOwnHours: false })),
    ].sort((a, b) => a.week.workweekKey.localeCompare(b.week.workweekKey)),
  };
}

function isSame(saved: SavedPayrun, record: PayrunRecord): boolean {
  const { sequence: _sequence, ...rest } = saved;
  return isDeepStrictEqual(rest, record);
}

function assertFits(
  record: PayrunRecord,
  existing: SavedPayrun | undefined,
  others: readonly SavedPayrun[],
): void {
  if (existing && !overlaps(existing, record)) {
    throw new PayrunConflictError(
      `Timecard "${record.timecardId}" is already saved for ${periodOf(existing)}. Give each pay period its own timecardId.`,
    );
  }

  const position = {
    payPeriod: record.payPeriod,
    sequence: existing?.sequence ?? Number.POSITIVE_INFINITY,
  };
  for (const { week, hasOwnHours } of record.workweeks) {
    if (!hasOwnHours) continue;
    for (const other of others) {
      const saved = weekOf(other, week.workweekKey);
      if (!saved?.hasOwnHours) continue;
      if (overlaps(other, record)) {
        throw new PayrunConflictError(
          `Hours of workweek ${week.workweekKey} are already saved by timecard "${other.timecardId}" for ${periodOf(other)}. ` +
            'To correct them, send that timecardId again with all of its entries.',
        );
      }
      if (isBefore(other, position) && saved.week.workedMinutes > week.workedMinutes) {
        throw new DomainValidationError(
          `Workweek ${week.workweekKey} already has ${saved.week.workedMinutes} worked minutes saved by timecard "${other.timecardId}", but this pay run counts only ${week.workedMinutes}. ` +
            'Give the hours of the earlier pay period in priorPeriodEntries.',
        );
      }
    }
  }

  const later = others.filter(
    (p) => isBefore(position, p) || (existing !== undefined && isBefore(existing, p)),
  );
  if (later.length > 0) throw builtOnError(record.timecardId, later);
}

function builtOnError(timecardId: string, later: readonly SavedPayrun[]): PayrunConflictError {
  const names = [...later]
    .sort((a, b) => (isBefore(a, b) ? 1 : -1))
    .map((p) => `"${p.timecardId}"`)
    .join(', ');
  return new PayrunConflictError(
    `Timecard "${timecardId}" shares workweeks with later saved pay runs: ${names}. ` +
      'Delete those in that order, make this change, then calculate them again.',
  );
}

function periodOf({ payPeriod }: PayrunRecord): string {
  return `${payPeriod.startDate}..${payPeriod.endDate}`;
}
