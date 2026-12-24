import { DomainValidationError } from '../types.js';
import type {
  LocalWageRules,
  MinimumWageRule,
  PolicyConfig,
  TipCreditRule,
} from '../value-objects/PolicyConfig.js';
import type { WorkInterval } from '../value-objects/WorkInterval.js';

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

export interface ApplicableMinimumWage {
  readonly hourlyMinor: number;
  readonly ruleId: string;
  /** Where the rate comes from, e.g. "US-CA" or "San Francisco". */
  readonly place: string;
}

/**
 * The city or county rules for an entry, or for the pay run's own locality when no entry is
 * given. Undefined outside any locality, and when the minimum wage check is turned off.
 */
export function localWageRulesFor(
  policy: PolicyConfig,
  interval?: WorkInterval,
): LocalWageRules | undefined {
  if (!policy.jurisdiction.minimumWage) return undefined;
  const code =
    interval?.localityCode === undefined ? policy.localWages?.defaultCode : interval.localityCode;
  if (code === undefined || code === null) return undefined;
  const rules = policy.localWages?.byCode.get(code);
  if (!rules) throw new DomainValidationError(`No local wage rules are configured for "${code}"`);
  return rules;
}

/** The higher of the jurisdiction's and the locality's minimum wage on a local date. */
export function applicableMinimumWage(
  policy: PolicyConfig,
  interval: WorkInterval | undefined,
  localDate: string,
): ApplicableMinimumWage | undefined {
  const rule = policy.jurisdiction.minimumWage;
  if (!rule) return undefined;
  const base = minimumWageOn(rule, localDate);
  const local = localWageRulesFor(policy, interval);
  const localRate = local && minimumWageOn(local.minimumWage, localDate);
  if (local && localRate !== undefined && localRate > (base ?? -1)) {
    return { hourlyMinor: localRate, ruleId: local.minimumWage.ruleId, place: local.name };
  }
  return base === undefined
    ? undefined
    : { hourlyMinor: base, ruleId: rule.ruleId, place: policy.jurisdiction.id };
}

/** The locality's own tip credit limit where it has one, otherwise the jurisdiction's. */
export function applicableTipCredit(
  policy: PolicyConfig,
  interval: WorkInterval | undefined,
  localDate: string,
): (TipCreditRule & { readonly place: string }) | undefined {
  const local = localWageRulesFor(policy, interval);
  const localMaximum = local?.tipCredit && minimumWageOn(local.tipCredit, localDate);
  if (local?.tipCredit && localMaximum !== undefined) {
    return { ruleId: local.tipCredit.ruleId, maximumHourlyMinor: localMaximum, place: local.name };
  }
  const rule = policy.jurisdiction.tipCredit;
  return rule && { ...rule, place: policy.jurisdiction.id };
}
