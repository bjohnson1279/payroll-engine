import { describe, expect, it } from 'vitest';
import {
  JURISDICTION_PRESETS,
  LOCAL_MINIMUM_WAGES,
  describeExpiringRates,
  loadedRates,
  loadedSalaryMinimums,
  ratesRunningOut,
  type LoadedRate,
} from '../../src/domain/index.js';

/** How long before rates run out this suite, and so CI, starts to fail. */
const LEAD_DAYS = 30;

const rate = (id: string, ratesKnownThrough: string): LoadedRate => ({
  id,
  name: id,
  ratesKnownThrough,
  tiers: [{ minimumEmployees: 1, schedule: [{ effectiveDate: '2026-07-01', hourlyMinor: 1800 }] }],
  source: `https://example.com/${id}`,
});

// This test reads today's date on purpose. If it fails, follow docs/wage-rate-check.md.
describe('Loaded minimum wages and exempt salaries', () => {
  it(`do not run out within ${LEAD_DAYS} days`, () => {
    const today = new Date().toISOString().slice(0, 10);
    const expiring = ratesRunningOut(today, LEAD_DAYS);
    expect(expiring, describeExpiringRates(expiring)).toEqual([]);
  });

  it('cover every jurisdiction and locality, each with an end date and a source', () => {
    const rates = loadedRates();
    expect(rates.map((r) => r.id).sort()).toEqual(
      [...Object.keys(JURISDICTION_PRESETS), ...Object.keys(LOCAL_MINIMUM_WAGES)].sort(),
    );
    for (const r of rates) {
      expect(r.ratesKnownThrough, r.id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(r.source, r.id).toMatch(/^https:\/\//);
      for (const tier of r.tiers) {
        const dates = tier.schedule.map((s) => s.effectiveDate);
        expect(dates, `${r.id} steps in date order`).toEqual([...new Set(dates)].sort());
        expect(dates.at(-1)! <= r.ratesKnownThrough, `${r.id} ends after its newest rate`).toBe(true);
      }
    }
  });

  it('cover the exempt salary of every jurisdiction, each with an end date and a source', () => {
    const minimums = loadedSalaryMinimums();
    expect(minimums.map((m) => m.id)).toEqual(Object.keys(JURISDICTION_PRESETS));
    for (const m of minimums) {
      expect(m.source, m.id).toMatch(/^https:\/\//);
      for (const schedule of [m.schedule, m.computerSchedule ?? m.schedule]) {
        const dates = schedule.map((s) => s.effectiveDate);
        expect(dates, `${m.id} steps in date order`).toEqual([...new Set(dates)].sort());
        expect(dates.at(-1)! <= m.ratesKnownThrough, `${m.id} ends after its newest amount`).toBe(true);
      }
    }
  });

  it('keep the California and Alaska exempt salary at 80 hours of minimum wage', () => {
    for (const code of ['US-CA', 'US-AK']) {
      const { minimumWage, exemptSalary } = JURISDICTION_PRESETS[code]!;
      expect(exemptSalary!.schedule).toEqual(
        minimumWage!.schedule.map((s) => ({ effectiveDate: s.effectiveDate, weeklyMinor: s.hourlyMinor * 80 })),
      );
    }
  });

  it('end the day before the first anniversary of the newest rate in every locality', () => {
    for (const { code, tiers, ratesKnownThrough } of Object.values(LOCAL_MINIMUM_WAGES)) {
      const [year, month, day] = tiers[0]!.schedule.at(-1)!.effectiveDate.split('-').map(Number);
      const lastDay = new Date(Date.UTC(year! + 1, month! - 1, day! - 1)).toISOString().slice(0, 10);
      expect(ratesKnownThrough, code).toBe(lastDay);
    }
  });

  it("keep Nevada's daily overtime threshold in step with its minimum wage", () => {
    const nevada = JURISDICTION_PRESETS['US-NV']!;
    expect(nevada.dailyWageThreshold!.minWageHourlyMinor).toBe(nevada.minimumWage!.schedule.at(-1)!.hourlyMinor);
  });
});

describe('Rates running out', () => {
  const rates = [rate('winter', '2027-12-31'), rate('summer', '2027-06-30')];
  const on = (date: string) => ratesRunningOut(date, 30, rates).map((r) => r.id);

  it('include exempt salaries unless told otherwise', () => {
    expect(ratesRunningOut('2027-12-31', 1).map((r) => r.name)).toContain('US Federal FLSA Baseline (Illustrative), exempt salary');
  });

  it('are reported once they no longer cover the whole lead time, soonest first', () => {
    expect(on('2027-05-31')).toEqual([]);
    expect(on('2027-06-01')).toEqual(['summer']);
    expect(on('2027-12-01')).toEqual(['summer']);
    expect(on('2027-12-02')).toEqual(['summer', 'winter']);
  });

  it('are described with their last date and where to look', () => {
    const text = describeExpiringRates([rates[1]!]);
    expect(text).toContain('summer: known through 2027-06-30, https://example.com/summer');
    expect(text).toContain('docs/wage-rate-check.md');
  });
});
