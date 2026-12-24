import type { SerializableWorkweekHours } from './CalculatePayrunUseCase.js';

export interface EmployeeKey {
  /** Whose employee this is: the API client, or whatever the host application separates by. */
  readonly tenant: string;
  readonly employeeId: string;
}

export interface SavedWorkweek {
  readonly week: SerializableWorkweekHours;
  /** False for an earlier week the pay run only paid a bonus or other earnings for. */
  readonly hasOwnHours: boolean;
}

/** What one pay run left behind: its workweeks as they stood once it was calculated. */
export interface PayrunRecord {
  readonly timecardId: string;
  readonly statementId: string;
  readonly payPeriod: { readonly startDate: string; readonly endDate: string };
  readonly currency: string;
  readonly workweeks: readonly SavedWorkweek[];
}

export interface SavedPayrun extends PayrunRecord {
  /** Order of first saving. Saving a timecard again keeps its number. */
  readonly sequence: number;
}

export interface PayrunHistoryReader {
  find(employee: EmployeeKey, timecardId: string): Promise<SavedPayrun | undefined>;
  /** Every saved pay run that holds at least one of these workweeks, in any order. */
  findByWorkweeks(
    employee: EmployeeKey,
    workweekKeys: readonly string[],
  ): Promise<readonly SavedPayrun[]>;
}

export interface PayrunHistoryWriter extends PayrunHistoryReader {
  /** Adds the pay run, or replaces the one saved for the same timecard. */
  save(employee: EmployeeKey, payrun: PayrunRecord): Promise<void>;
  delete(employee: EmployeeKey, timecardId: string): Promise<void>;
}

/**
 * Where saved pay runs are kept. PostgresPayrunHistory and MemoryPayrunHistory are included;
 * an application importing the engine can supply its own.
 */
export interface PayrunHistory extends PayrunHistoryReader {
  /**
   * Runs `work` while nothing else can change this employee's pay runs. Its writes are kept
   * together when it resolves, and none are kept when it rejects.
   */
  update<T>(employee: EmployeeKey, work: (history: PayrunHistoryWriter) => Promise<T>): Promise<T>;
}
