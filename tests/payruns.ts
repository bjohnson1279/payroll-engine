import type { CalculatePayrunInput } from '../src/index.js';

/** A Monday-to-Friday FLSA week at $20/hr, starting 09:00 in New York (summer dates only). */
export function week(
  monday: string,
  hoursPerDay: number,
  extra: Partial<CalculatePayrunInput> = {},
): CalculatePayrunInput {
  return {
    employeeId: 'emp-1',
    payPeriod: { startDate: monday, endDate: addDays(monday, 6) },
    timezone: 'America/New_York',
    baseRateMinor: 2000,
    jurisdictionCode: 'US-FLSA',
    entries: days(monday, [0, 1, 2, 3, 4], hoursPerDay),
    ...extra,
  };
}

export function days(
  monday: string,
  offsets: readonly number[],
  hours: number,
): CalculatePayrunInput['entries'] {
  return offsets.map((offset) => {
    const date = addDays(monday, offset);
    const start = Date.parse(`${date}T13:00:00Z`);
    return {
      id: date,
      startUtc: new Date(start).toISOString(),
      endUtc: new Date(start + hours * 3_600_000).toISOString(),
      kind: 'WORKED' as const,
    };
  });
}

/** A production bonus paid in the week of `monday` for `earnedWorkweekKeys`. */
export function bonus(
  monday: string,
  amountMinor: number,
  earnedWorkweekKeys: readonly string[],
): Pick<CalculatePayrunInput, 'bonuses'> {
  return {
    bonuses: [
      { id: `bonus-${monday}`, amountMinor, bonusType: 'PRODUCTION', paidOn: monday, earnedWorkweekKeys },
    ],
  };
}

export function addDays(date: string, count: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + count * 86_400_000).toISOString().slice(0, 10);
}
