import type {
  EmployeeKey,
  PayrunHistory,
  PayrunHistoryWriter,
  PayrunRecord,
  SavedPayrun,
} from './PayrunHistory.js';

type EmployeePayruns = ReadonlyMap<string, SavedPayrun>;

/** Keeps pay runs in this process only: for tests and trying things out. */
export class MemoryPayrunHistory implements PayrunHistory {
  private readonly employees = new Map<string, EmployeePayruns>();
  private readonly queues = new Map<string, Promise<unknown>>();
  private lastSequence = 0;

  async find(employee: EmployeeKey, timecardId: string): Promise<SavedPayrun | undefined> {
    return this.payrunsOf(employee).get(timecardId);
  }

  async findByWorkweeks(
    employee: EmployeeKey,
    workweekKeys: readonly string[],
  ): Promise<readonly SavedPayrun[]> {
    return holding(this.payrunsOf(employee), workweekKeys);
  }

  async update<T>(
    employee: EmployeeKey,
    work: (history: PayrunHistoryWriter) => Promise<T>,
  ): Promise<T> {
    const id = idOf(employee);
    const previous = this.queues.get(id) ?? Promise.resolve();
    const run = previous.then(async () => {
      const draft = new Map(this.payrunsOf(employee));
      const result = await work({
        find: async (_employee, timecardId) => draft.get(timecardId),
        findByWorkweeks: async (_employee, keys) => holding(draft, keys),
        save: async (_employee, payrun: PayrunRecord) => {
          const sequence = draft.get(payrun.timecardId)?.sequence ?? ++this.lastSequence;
          draft.set(payrun.timecardId, structuredClone({ ...payrun, sequence }));
        },
        delete: async (_employee, timecardId) => {
          draft.delete(timecardId);
        },
      });
      this.employees.set(id, draft);
      return result;
    });
    const settled = run.catch(() => undefined);
    this.queues.set(id, settled);
    void settled.then(() => {
      if (this.queues.get(id) === settled) this.queues.delete(id);
    });
    return run;
  }

  private payrunsOf(employee: EmployeeKey): EmployeePayruns {
    return this.employees.get(idOf(employee)) ?? new Map();
  }
}

function idOf({ tenant, employeeId }: EmployeeKey): string {
  return JSON.stringify([tenant, employeeId]);
}

function holding(payruns: EmployeePayruns, workweekKeys: readonly string[]): SavedPayrun[] {
  const keys = new Set(workweekKeys);
  return [...payruns.values()].filter((p) => p.workweeks.some((w) => keys.has(w.week.workweekKey)));
}
