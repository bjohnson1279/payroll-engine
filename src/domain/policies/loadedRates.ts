import type { LocalMinimumWageTier, WeeklySalaryStep } from '../value-objects/PolicyConfig.js';
import { LOCAL_MINIMUM_WAGES } from './localMinimumWages.js';
import { JURISDICTION_PRESETS } from './presets.js';

/** A rate as loaded, and how long it can be relied on. */
export interface DatedRate {
  readonly id: string;
  readonly name: string;
  readonly ratesKnownThrough: string;
  readonly source: string;
}

/** One jurisdiction's or locality's minimum wage. */
export interface LoadedRate extends DatedRate {
  readonly tiers: readonly LocalMinimumWageTier[];
}

/** One jurisdiction's minimum salary for employees exempt from overtime. */
export interface LoadedSalaryMinimum extends DatedRate {
  readonly schedule: readonly WeeklySalaryStep[];
  readonly computerSchedule?: readonly WeeklySalaryStep[];
}

/** Every built-in minimum wage: the jurisdiction presets, then the localities. */
export function loadedRates(): LoadedRate[] {
  const jurisdictions = Object.values(JURISDICTION_PRESETS).map(({ id, name, minimumWage }) => {
    if (!minimumWage?.ratesKnownThrough || !minimumWage.source) {
      throw new Error(`Preset ${id} needs a minimumWage with ratesKnownThrough and source`);
    }
    return {
      id,
      name,
      tiers: [{ minimumEmployees: 1, schedule: minimumWage.schedule }],
      ratesKnownThrough: minimumWage.ratesKnownThrough,
      source: minimumWage.source,
    };
  });
  const localities = Object.values(LOCAL_MINIMUM_WAGES).map(
    ({ code, name, tiers, ratesKnownThrough, source }) => ({ id: code, name, tiers, ratesKnownThrough, source }),
  );
  return [...jurisdictions, ...localities];
}

/** The built-in minimum salary for exempt employees of every jurisdiction preset. */
export function loadedSalaryMinimums(): LoadedSalaryMinimum[] {
  return Object.values(JURISDICTION_PRESETS).map(({ id, name, exemptSalary }) => {
    if (!exemptSalary?.ratesKnownThrough || !exemptSalary.source) {
      throw new Error(`Preset ${id} needs an exemptSalary with ratesKnownThrough and source`);
    }
    const { schedule, computerSchedule, ratesKnownThrough, source } = exemptSalary;
    return { id, name: `${name}, exempt salary`, schedule, computerSchedule, ratesKnownThrough, source };
  });
}

/** Rates that do not cover every day from `asOf` through `leadDays` later, soonest to run out first. */
export function ratesRunningOut(
  asOf: string,
  leadDays: number,
  rates: readonly DatedRate[] = [...loadedRates(), ...loadedSalaryMinimums()],
): DatedRate[] {
  const neededThrough = new Date(Date.parse(`${asOf}T00:00:00Z`) + leadDays * 86_400_000)
    .toISOString()
    .slice(0, 10);
  return rates
    .filter((r) => r.ratesKnownThrough < neededThrough)
    .sort((a, b) => a.ratesKnownThrough.localeCompare(b.ratesKnownThrough));
}

export function describeExpiringRates(rates: readonly DatedRate[]): string {
  return [
    `${rates.length} minimum wage(s) or exempt salary minimum(s) are about to run out. Add the next rates as described in docs/wage-rate-check.md:`,
    ...rates.map((r) => `- ${r.name}: known through ${r.ratesKnownThrough}, ${r.source}`),
  ].join('\n');
}
