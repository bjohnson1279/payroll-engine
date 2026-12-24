import type { MinimumWageRule } from '../value-objects/PolicyConfig.js';

/** Minimum hourly rate (minor units) in effect on a local date, or undefined if none yet. */
export function minimumWageOn(rule: MinimumWageRule, localDate: string): number | undefined {
  let rate: number | undefined;
  let rateDate = '';
  for (const step of rule.schedule) {
    if (step.effectiveDate <= localDate && step.effectiveDate >= rateDate) {
      rate = step.hourlyMinor;
      rateDate = step.effectiveDate;
    }
  }
  return rate;
}
