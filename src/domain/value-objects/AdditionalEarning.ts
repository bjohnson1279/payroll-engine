import { DomainValidationError, type AdditionalEarningType, type BonusAllocationMethod } from '../types.js';
import type { Money } from './Money.js';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Customer tips: never part of the regular rate (29 CFR 531.60). */
export const TIP_TYPES: ReadonlySet<AdditionalEarningType> = new Set(['TIPS', 'CASH_TIPS']);

/** Earnings that can pay for hours marked `paidByOutput`. */
export const OUTPUT_TYPES: ReadonlySet<AdditionalEarningType> = new Set([
  'PIECE_RATE',
  'COMMISSION',
  'SERVICE_CHARGE',
]);

/**
 * Pay other than hourly wages and bonuses. Everything but tips is included in the regular
 * rate of the workweek it was earned in. Give exactly one of three shapes:
 *  - `amount` + `earnedOn`: earned on one date, or in the workweek containing it.
 *  - `amount` + `paidOn` + `earnedWorkweekKeys`: earned over other or several workweeks, such as
 *    a monthly commission worked out later (29 CFR 778.119-.120).
 *  - `hourly` + `entryIds` (SHIFT_DIFFERENTIAL only): extra pay per hour on those worked entries.
 */
export interface AdditionalEarning {
  readonly id: string;
  readonly type: AdditionalEarningType;
  readonly amount?: Money;
  readonly earnedOn?: string;
  readonly paidOn?: string;
  readonly earnedWorkweekKeys?: readonly string[];
  /** Only with earnedWorkweekKeys. Default EQUAL_PER_WEEK. */
  readonly allocation?: BonusAllocationMethod;
  readonly hourly?: Money;
  readonly entryIds?: readonly string[];
  readonly description?: string;
  /**
   * With earnedOn: paid in the prior pay period and given only because it was earned in a
   * workweek shared with this one. Hourly differentials take this from their entries.
   */
  readonly isCarryIn?: boolean;
}

export function validateAdditionalEarning(earning: AdditionalEarning): void {
  if (!earning.id || earning.id.trim().length === 0) {
    throw new DomainValidationError('Additional earning id must be a non-empty string');
  }
  const fail = (message: string): never => {
    throw new DomainValidationError(`Additional earning "${earning.id}" ${message}`);
  };
  const { amount, hourly, earnedOn, paidOn, earnedWorkweekKeys: weeks, entryIds } = earning;

  if (hourly !== undefined || entryIds !== undefined) {
    if (earning.type !== 'SHIFT_DIFFERENTIAL') fail('has an hourly rate, which only SHIFT_DIFFERENTIAL may have');
    if (hourly === undefined || !entryIds?.length) fail('must give the hourly rate and entryIds together');
    if (amount !== undefined || earnedOn !== undefined || paidOn !== undefined || weeks !== undefined) {
      fail('is hourly on entryIds, so it must not also give an amount, dates or workweeks');
    }
    if (hourly!.minorUnits <= 0) fail('hourly rate must be positive');
    if (new Set(entryIds).size !== entryIds!.length) fail('lists the same entry twice');
  } else {
    if (amount === undefined) {
      fail('must give an amount, or an hourly rate with entryIds');
      return;
    }
    if (amount.minorUnits <= 0) fail('amount must be positive');
    if ((earnedOn === undefined) === (weeks === undefined)) {
      fail('must give either earnedOn or earnedWorkweekKeys with paidOn');
    }
    if ((weeks === undefined) !== (paidOn === undefined)) {
      fail('must give paidOn and earnedWorkweekKeys together');
    }
    if (weeks !== undefined) {
      if (TIP_TYPES.has(earning.type)) fail('is tips, which must give earnedOn');
      if (weeks.length === 0 || new Set(weeks).size !== weeks.length) {
        fail('earnedWorkweekKeys must list at least one workweek, each once');
      }
    }
    for (const date of [earnedOn, paidOn, ...(weeks ?? [])]) {
      if (date !== undefined && !ISO_DATE.test(date)) fail(`dates must be YYYY-MM-DD: "${date}"`);
    }
  }
  if (earning.allocation !== undefined && weeks === undefined) {
    fail('has an allocation, which only applies with earnedWorkweekKeys');
  }
}
