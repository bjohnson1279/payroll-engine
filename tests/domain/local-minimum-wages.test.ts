import { describe, expect, it } from 'vitest';
import {
  CalculatePayrunUseCase,
  type CalculatePayrunInput,
  type PayrunCalculationOutput,
} from '../../src/application/CalculatePayrunUseCase.js';
import { JURISDICTION_PRESETS, LOCAL_MINIMUM_WAGES, minimumWageOn } from '../../src/domain/index.js';

const uc = new CalculatePayrunUseCase();

/** A worked entry on a local date in Pacific time (winter: UTC-8); hours may run past 24. */
const work = (date: string, from: number, to: number, extra: object = {}) => {
  const midnight = Date.parse(`${date}T08:00:00Z`);
  return {
    id: `${date}-${from}`,
    startUtc: new Date(midnight + from * 3_600_000).toISOString(),
    endUtc: new Date(midnight + to * 3_600_000).toISOString(),
    kind: 'WORKED' as const,
    ...extra,
  };
};

const run = (over: Partial<CalculatePayrunInput>): PayrunCalculationOutput =>
  uc.execute({
    employeeId: 'emp-local',
    payPeriod: { startDate: '2027-01-04', endDate: '2027-01-10' },
    timezone: 'America/Los_Angeles',
    baseRateMinor: 1900,
    jurisdictionCode: 'US-CA',
    entries: [work('2027-01-04', 9, 13)],
    ...over,
  });

/** Lowest hourly rate accepted for 4h on a date. */
const accepts = (rate: number, date: string, over: Partial<CalculatePayrunInput>) => () =>
  run({
    payPeriod: { startDate: date, endDate: date },
    baseRateMinor: rate,
    entries: [work(date, 9, 13)],
    ...over,
  });

describe('Local minimum wage rates', () => {
  // [locality, employer size, last date of the old rate, old rate, new rate from the next day]
  it.each([
    ['US-CA-ALAMEDA', undefined, '2026-06-30', 1746, 1776],
    ['US-CA-BELMONT', undefined, '2026-12-31', 1895, 1960],
    ['US-CA-BERKELEY', undefined, '2026-06-30', 1918, 1961],
    ['US-CA-BURLINGAME', undefined, '2026-12-31', 1786, 1847],
    ['US-CA-CUPERTINO', undefined, '2026-12-31', 1870, 1925],
    ['US-CA-DALY-CITY', undefined, '2026-12-31', 1750, 1810],
    ['US-CA-EAST-PALO-ALTO', undefined, '2026-12-31', 1790, 1850],
    ['US-CA-EL-CERRITO', undefined, '2026-12-31', 1882, 1936],
    ['US-CA-EMERYVILLE', undefined, '2026-06-30', 1990, 2034],
    ['US-CA-FOSTER-CITY', undefined, '2026-12-31', 1785, 1836],
    ['US-CA-FREMONT', undefined, '2026-06-30', 1775, 1805],
    ['US-CA-HALF-MOON-BAY', undefined, '2026-12-31', 1791, 1852],
    ['US-CA-HAYWARD', 25, '2026-12-31', 1690, 1740],
    ['US-CA-HAYWARD', 26, '2026-12-31', 1779, 1839],
    ['US-CA-LOS-ALTOS', undefined, '2026-12-31', 1870, 1925],
    ['US-CA-LOS-ANGELES', undefined, '2026-06-30', 1787, 1842],
    ['US-CA-LOS-ANGELES-COUNTY', undefined, '2026-06-30', 1781, 1847],
    ['US-CA-MALIBU', undefined, '2026-06-30', 1727, 1791],
    ['US-CA-MENLO-PARK', undefined, '2026-12-31', 1755, 1805],
    ['US-CA-MILPITAS', undefined, '2026-06-30', 1820, 1850],
    ['US-CA-MOUNTAIN-VIEW', undefined, '2026-12-31', 1970, 2025],
    ['US-CA-NOVATO', 25, '2026-12-31', 1690, 1740],
    ['US-CA-NOVATO', 26, '2026-12-31', 1746, 1797],
    ['US-CA-NOVATO', 99, '2026-12-31', 1746, 1797],
    ['US-CA-NOVATO', 100, '2026-12-31', 1773, 1825],
    ['US-CA-OAKLAND', undefined, '2026-12-31', 1734, 1785],
    ['US-CA-PALO-ALTO', undefined, '2026-12-31', 1870, 1925],
    ['US-CA-PASADENA', undefined, '2026-06-30', 1804, 1857],
    ['US-CA-PETALUMA', undefined, '2026-12-31', 1831, 1893],
    ['US-CA-REDWOOD-CITY', undefined, '2026-12-31', 1865, 1930],
    ['US-CA-RICHMOND', undefined, '2026-12-31', 1918, 1961],
    ['US-CA-SAN-CARLOS', undefined, '2026-12-31', 1775, 1835],
    ['US-CA-SAN-DIEGO', undefined, '2026-12-31', 1775, 1835],
    ['US-CA-SAN-FRANCISCO', undefined, '2026-06-30', 1918, 1961],
    ['US-CA-SAN-JOSE', undefined, '2026-12-31', 1845, 1900],
    ['US-CA-SAN-MATEO', undefined, '2026-12-31', 1860, 1925],
    ['US-CA-SAN-MATEO-COUNTY', undefined, '2026-12-31', 1795, 1858],
    ['US-CA-SANTA-CLARA', undefined, '2026-12-31', 1870, 1925],
    ['US-CA-SANTA-MONICA', undefined, '2026-06-30', 1781, 1847],
    ['US-CA-SANTA-ROSA', undefined, '2026-12-31', 1821, 1883],
    ['US-CA-SONOMA', 25, '2026-12-31', 1738, 1797],
    ['US-CA-SONOMA', 26, '2026-12-31', 1847, 1910],
    ['US-CA-SOUTH-SAN-FRANCISCO', undefined, '2026-12-31', 1815, 1875],
    ['US-CA-SUNNYVALE', undefined, '2026-12-31', 1950, 2005],
    ['US-CA-WEST-HOLLYWOOD', undefined, '2026-12-31', 2025, 2094],
    ['US-CO-BOULDER', undefined, '2026-12-31', 1682, 1817],
    ['US-CO-BOULDER-COUNTY', undefined, '2026-12-31', 1682, 1743],
    ['US-CO-DENVER', undefined, '2026-12-31', 1929, 1984],
    ['US-CO-EDGEWATER', undefined, '2026-12-31', 1817, 1984],
  ])('%s (size %s): %s is the last day at %i, then %i', (localityCode, employerSize, lastDay, oldRate, newRate) => {
    const next = new Date(Date.parse(lastDay) + 86_400_000).toISOString().slice(0, 10);
    const over = { localityCode, employerSize, jurisdictionCode: localityCode.slice(0, 5) };
    expect(accepts(oldRate, lastDay, over)).not.toThrow();
    expect(accepts(oldRate - 1, lastDay, over)).toThrow(/minimum wage/);
    expect(accepts(newRate, next, over)).not.toThrow();
    expect(accepts(newRate - 1, next, over)).toThrow(/minimum wage/);
  });

  it('are never below the state rate while they are current', () => {
    for (const local of Object.values(LOCAL_MINIMUM_WAGES)) {
      const state = JURISDICTION_PRESETS[local.jurisdictionId]!.minimumWage!;
      for (const tier of local.tiers) {
        for (const step of tier.schedule) {
          expect(step.hourlyMinor, `${local.code} ${step.effectiveDate}`).toBeGreaterThanOrEqual(
            minimumWageOn(state, step.effectiveDate) ?? 0,
          );
        }
      }
    }
  });
});

describe('Choosing the locality', () => {
  it('names the city, the rate and the rule when pay is too low', () => {
    expect(() => run({ localityCode: 'US-CA-SAN-FRANCISCO' })).toThrow(
      /below the San Francisco minimum wage of \$19\.61\/hr \[CA_SAN_FRANCISCO_MINIMUM_WAGE\]/,
    );
  });

  it('applies an entry locality to that entry only', () => {
    const inSf = work('2027-01-05', 9, 13, { localityCode: 'US-CA-SAN-FRANCISCO' });
    expect(() => run({ entries: [work('2027-01-04', 9, 13), inSf] })).toThrow(/"2027-01-05-9".*San Francisco/);
    expect(
      run({ entries: [work('2027-01-04', 9, 13), { ...inSf, rateMinor: 1961 }] }).grossPay.minorUnits,
    ).toBe(4 * 1900 + 4 * 1961);
  });

  it('lets an entry opt out of the pay run locality with null', () => {
    const entries = [work('2027-01-04', 9, 13, { localityCode: null })];
    expect(() => run({ localityCode: 'US-CA-SAN-FRANCISCO', entries })).not.toThrow();
  });

  it('keeps the state minimum wage when it is higher than the local rate', () => {
    // Malibu's $17.27 would be under a state rate raised to $18.
    const policyOverrides = {
      overrideId: 'state-up',
      minimumWage: { ruleId: 'STATE_UP', schedule: [{ effectiveDate: '2026-01-01', hourlyMinor: 1800 }] },
    };
    expect(accepts(1799, '2027-01-04', { localityCode: 'US-CA-MALIBU', policyOverrides })).toThrow(/\[STATE_UP\]/);
  });

  it('turns the local check off together with the state one', () => {
    const policyOverrides = { overrideId: 'off', minimumWage: null };
    expect(accepts(100, '2027-01-04', { localityCode: 'US-CA-SAN-FRANCISCO', policyOverrides })).not.toThrow();
  });

  it('rejects an unknown locality, one in another state, and a missing or invalid employer size', () => {
    expect(() => run({ localityCode: 'US-CA-FRESNO' })).toThrow(/Unsupported localityCode.*US-CA-SAN-FRANCISCO/);
    expect(() => run({ localityCode: 'US-CO-DENVER' })).toThrow(/US-CO-DENVER.*US-CO.*US-CA/);
    expect(() => run({ localityCode: 'constructor' })).toThrow(/Unsupported localityCode/);
    expect(() => run({ localityCode: 'US-CA-SONOMA' })).toThrow(/employerSize/);
    expect(() => run({ localityCode: 'US-CA-SONOMA', employerSize: 0 })).toThrow(/employerSize/);
  });
});

describe('Local minimum wage in the audit trail', () => {
  const notes = (out: PayrunCalculationOutput, ruleId: string) => out.auditTrail.filter((e) => e.ruleId === ruleId);

  it('records each locality used, once', () => {
    const entries = [work('2027-01-04', 9, 13), work('2027-01-05', 9, 13)];
    const out = run({ localityCode: 'US-CA-SAN-DIEGO', entries });
    expect(notes(out, 'CA_SAN_DIEGO_MINIMUM_WAGE')).toHaveLength(1);
    expect(notes(out, 'CA_SAN_DIEGO_MINIMUM_WAGE_UNCONFIRMED')).toHaveLength(0);
  });

  it.each([
    ['after the last published rate', 'US-CA-SAN-FRANCISCO', '2027-07-01', 1],
    ['on the last day of it', 'US-CA-SAN-FRANCISCO', '2027-06-30', 0],
    ['before the first loaded rate', 'US-CA-SAN-DIEGO', '2025-12-31', 1],
  ])('warns for work %s', (_name, localityCode, date, count) => {
    const out = accepts(2500, date, { localityCode })();
    expect(notes(out, `${localityCode.slice(3).replaceAll('-', '_')}_MINIMUM_WAGE_UNCONFIRMED`)).toHaveLength(count);
  });
});

describe('Local minimum wage in other rules', () => {
  const amounts = (out: PayrunCalculationOutput, category: string) =>
    out.lines.filter((l) => l.category === category).map((l) => l.amount.minorUnits);

  it('sets the split shift premium', () => {
    const entries = [work('2027-01-04', 8, 11), work('2027-01-04', 14, 17)];
    // 7h x $19.61 - 6h x $20 = $17.27; at the state rate 7h x $17.40 is only $1.80 more.
    const at = (localityCode?: string) =>
      amounts(run({ baseRateMinor: 2000, entries, localityCode }), 'SPLIT_SHIFT_PREMIUM');
    expect(at('US-CA-SAN-FRANCISCO')).toEqual([1727]);
    expect(at()).toEqual([180]);
  });

  it('prices each part of a split shift at its own locality, and the extra hour at the higher one', () => {
    const entries = [
      work('2027-01-04', 8, 11, { localityCode: 'US-CA-SAN-DIEGO' }),
      work('2027-01-04', 14, 17, { localityCode: 'US-CA-SAN-FRANCISCO' }),
    ];
    // 3 x 18.35 + 3 x 19.61 + 19.61 - 120 = 13.49
    expect(amounts(run({ baseRateMinor: 2000, entries }), 'SPLIT_SHIFT_PREMIUM')).toEqual([1349]);
  });

  it('is the least paid for reporting time when nothing was worked', () => {
    const over = { baseRateMinor: 1000, entries: [], workdays: [{ date: '2027-01-04', scheduledMinutes: 480 }] };
    expect(amounts(run({ ...over, localityCode: 'US-CA-SAN-FRANCISCO' }), 'REPORTING_TIME_PAY')).toEqual([4 * 1961]);
    expect(amounts(run(over), 'REPORTING_TIME_PAY')).toEqual([4 * 1740]);
  });

  it('must be covered by piece-rate and commission pay', () => {
    const paying = (amountMinor: number) => () =>
      run({
        localityCode: 'US-CA-SAN-FRANCISCO',
        entries: [work('2027-01-04', 9, 13, { paidByOutput: true })],
        additionalEarnings: [{ id: 'pc', type: 'PIECE_RATE', amountMinor, earnedOn: '2027-01-04' }],
      });
    expect(paying(4 * 1961)).not.toThrow();
    expect(paying(4 * 1961 - 1)).toThrow(/minimum wage.*\[CA_SAN_FRANCISCO_MINIMUM_WAGE\]/);
  });
});

describe('Local tip credit', () => {
  const tipped = (localityCode: string, rate: number, tipCreditMinor: number, date = '2027-01-04', extra = {}) =>
    accepts(rate, date, {
      jurisdictionCode: localityCode.slice(0, 5),
      localityCode,
      entries: [work(date, 9, 13, { tipCreditMinor })],
      additionalEarnings: [{ id: 'tips', type: 'CASH_TIPS', amountMinor: 10000, earnedOn: date }],
      ...extra,
    });

  it.each([
    ['US-CO-DENVER', '2027-01-04', 1682, 302],
    ['US-CO-BOULDER', '2027-01-04', 1515, 302],
    ['US-CO-BOULDER-COUNTY', '2027-01-04', 1441, 302],
    ['US-CO-EDGEWATER', '2026-12-31', 1350, 467],
    ['US-CO-EDGEWATER', '2027-01-04', 1369, 615],
  ])('%s on %s allows $%i cents cash with a %i cent credit, and no more', (code, date, cash, credit) => {
    expect(tipped(code, cash, credit, date)).not.toThrow();
    expect(tipped(code, cash - 1, credit, date)).toThrow(/minimum wage/);
    expect(tipped(code, cash - 1, credit + 1, date)).toThrow(/tip credit.*more than/);
  });

  it('gives way to an explicit tipCredit override', () => {
    const rule = { ruleId: 'OWN_TIP', maximumHourlyMinor: 302 };
    const over = (tipCredit: typeof rule | null) => ({ policyOverrides: { overrideId: 'tip', tipCredit } });
    expect(tipped('US-CO-EDGEWATER', 1369, 615, undefined, over(rule))).toThrow(/\[OWN_TIP\]/);
    expect(tipped('US-CO-EDGEWATER', 1369, 615, undefined, over(null))).toThrow(/no tip credit/);
  });

  it('stays unavailable in California cities', () => {
    expect(tipped('US-CA-SAN-DIEGO', 1500, 335)).toThrow(/no tip credit/);
  });
});
