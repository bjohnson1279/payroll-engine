import { pathToFileURL } from 'node:url';
import { loadedRates } from '../domain/index.js';

/** Tab-separated newest rate of every built-in minimum wage, for the check in docs/wage-rate-check.md. */
export function listRates(): string {
  return loadedRates()
    .flatMap((rate) =>
      rate.tiers.map((tier) => {
        const newest = tier.schedule.at(-1)!;
        return [
          rate.id,
          rate.tiers.length > 1 ? `${tier.minimumEmployees}+ employees` : 'all employers',
          `$${(newest.hourlyMinor / 100).toFixed(2)} from ${newest.effectiveDate}`,
          `known through ${rate.ratesKnownThrough}`,
          rate.source,
        ].join('\t');
      }),
    )
    .join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(`${listRates()}\n`);
}
