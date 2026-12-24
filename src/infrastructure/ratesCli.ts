import { pathToFileURL } from 'node:url';
import { loadedRates, loadedSalaryMinimums } from '../domain/index.js';

/** Tab-separated newest rate of every built-in minimum wage and exempt salary, for the check in docs/wage-rate-check.md. */
export function listRates(): string {
  const wages = loadedRates()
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
    );
  const salaries = loadedSalaryMinimums().flatMap((minimum) =>
    [
      { appliesTo: 'exempt salary', schedule: minimum.schedule },
      { appliesTo: 'exempt salary, computer professionals', schedule: minimum.computerSchedule },
    ].flatMap(({ appliesTo, schedule }) => {
      const newest = schedule?.at(-1);
      if (!newest) return [];
      return [
        [
          minimum.id,
          appliesTo,
          `$${(newest.weeklyMinor / 100).toFixed(2)} a week from ${newest.effectiveDate}`,
          `known through ${minimum.ratesKnownThrough}`,
          minimum.source,
        ].join('\t'),
      ];
    }),
  );
  return [...wages, ...salaries].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(`${listRates()}\n`);
}
