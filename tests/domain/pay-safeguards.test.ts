import { describe, expect, it } from 'vitest';
import {
  CalculatePayrunUseCase,
  type CalculatePayrunInput,
  type PayrunTimeEntryInput,
} from '../../src/application/CalculatePayrunUseCase.js';
import {
  DomainValidationError,
  JURISDICTION_PRESETS,
  PayrollEngine,
  US_AK_JURISDICTION,
} from '../../src/domain/index.js';

const uc = new CalculatePayrunUseCase();

function entry(
  id: string,
  startUtc: string,
  endUtc: string,
  kind: PayrunTimeEntryInput['kind'] = 'WORKED',
): PayrunTimeEntryInput {
  return { id, startUtc, endUtc, kind };
}

const base: Omit<CalculatePayrunInput, 'jurisdictionCode' | 'entries' | 'timezone'> = {
  employeeId: 'emp-1',
  payPeriod: { startDate: '2026-07-06', endDate: '2026-07-12' },
  baseRateMinor: 2000,
};

describe('Minimum wage floor', () => {
  it('rejects a CA payrun paid below the state minimum wage', () => {
    expect(() =>
      uc.execute({
        ...base,
        baseRateMinor: 100,
        timezone: 'America/Los_Angeles',
        jurisdictionCode: 'US-CA',
        entries: [entry('a', '2026-07-06T15:00:00Z', '2026-07-06T23:00:00Z')],
      }),
    ).toThrow(/below the US-CA minimum wage of \$16\.90\/hr/);
  });

  it('checks shift-specific rates, not just the base rate', () => {
    expect(() =>
      uc.execute({
        ...base,
        timezone: 'America/New_York',
        jurisdictionCode: 'US-FLSA',
        entries: [{ ...entry('cheap', '2026-07-06T13:00:00Z', '2026-07-06T21:00:00Z'), rateMinor: 700 }],
      }),
    ).toThrow(DomainValidationError);
  });

  it('uses the rate in effect on the worked date (AK steps up on 2026-07-01)', () => {
    const rule = US_AK_JURISDICTION.minimumWage!;
    expect(PayrollEngine.minimumWageOn(rule, '2026-06-30')).toBe(1300);
    expect(PayrollEngine.minimumWageOn(rule, '2026-07-01')).toBe(1400);

    const run = (date: string) =>
      uc.execute({
        ...base,
        baseRateMinor: 1350,
        payPeriod: { startDate: date, endDate: date },
        timezone: 'America/Anchorage',
        jurisdictionCode: 'US-AK',
        entries: [entry('a', `${date}T17:00:00Z`, `${date}T21:00:00Z`)],
      });
    expect(run('2026-06-30').grossPay.minorUnits).toBe(5400);
    expect(() => run('2026-07-01')).toThrow(/minimum wage of \$14\.00/);
  });

  it('lets a policy override raise the floor (local ordinance) or disable it', () => {
    const input: CalculatePayrunInput = {
      ...base,
      baseRateMinor: 1700,
      timezone: 'America/Los_Angeles',
      jurisdictionCode: 'US-CA',
      entries: [entry('a', '2026-07-06T15:00:00Z', '2026-07-06T19:00:00Z')],
    };
    expect(uc.execute(input).grossPay.minorUnits).toBe(6800);
    expect(() =>
      uc.execute({
        ...input,
        policyOverrides: {
          overrideId: 'CITY_ORDINANCE',
          minimumWage: {
            ruleId: 'CITY_MIN_WAGE',
            schedule: [{ effectiveDate: '2026-01-01', hourlyMinor: 1900 }],
          },
        },
      }),
    ).toThrow(/\[CITY_MIN_WAGE\]/);
    expect(
      uc.execute({
        ...input,
        baseRateMinor: 100,
        policyOverrides: { overrideId: 'NO_FLOOR', minimumWage: null },
      }).grossPay.minorUnits,
    ).toBe(400);
  });
});

describe('2027 minimum wage rates', () => {
  it.each([
    // [jurisdiction, date, hourly minor units in effect]
    ['US-FLSA', '2026-12-31', 725],
    ['US-FLSA', '2027-01-01', 725],
    ['US-CA', '2026-12-31', 1690],
    ['US-CA', '2027-01-01', 1740],
    ['US-NV', '2026-12-31', 1200],
    ['US-NV', '2027-01-01', 1200],
    ['US-AK', '2027-01-01', 1400],
    ['US-AK', '2027-06-30', 1400],
    ['US-AK', '2027-07-01', 1500],
    ['US-CO', '2026-12-31', 1516],
    ['US-CO', '2027-01-01', 1571],
    ['PR', '2026-12-31', 1050],
    ['PR', '2027-01-01', 1050],
  ])('%s on %s is %i', (code, date, expected) => {
    expect(PayrollEngine.minimumWageOn(JURISDICTION_PRESETS[code]!.minimumWage!, date)).toBe(expected);
  });

  const newYear = {
    ...base,
    payPeriod: { startDate: '2026-12-28', endDate: '2027-01-03' },
    timezone: 'America/Los_Angeles',
    jurisdictionCode: 'US-CA',
  };

  it('applies the new CA rate only to the hours after midnight on New Year\'s Eve', () => {
    // 20:00 Dec 31 -> 04:00 Jan 1 PST at the 2026 rate
    expect(() =>
      uc.execute({
        ...newYear,
        baseRateMinor: 1690,
        entries: [entry('nye', '2027-01-01T04:00:00Z', '2027-01-01T12:00:00Z')],
      }),
    ).toThrow(/on 2027-01-01 is paid \$16\.90\/hr, below the US-CA minimum wage of \$17\.40/);
  });

  it('pays a shift across New Year\'s Eve when it is entered in two parts with each year\'s rate', () => {
    const out = uc.execute({
      ...newYear,
      baseRateMinor: 1690,
      workdays: [{ date: '2026-12-31', mealPeriod: 'PROVIDED' }],
      entries: [
        entry('nye-2026', '2027-01-01T04:00:00Z', '2027-01-01T08:00:00Z'),
        { ...entry('nye-2027', '2027-01-01T08:00:00Z', '2027-01-01T12:00:00Z'), rateMinor: 1740 },
      ],
    });
    expect(out.grossPay.minorUnits).toBe(4 * 1690 + 4 * 1740);
  });
});

describe('2027 minimum wage rates', () => {
  it.each([
    // [jurisdiction, date, hourly minor units in effect]
    ['US-FLSA', '2026-12-31', 725],
    ['US-FLSA', '2027-01-01', 725],
    ['US-CA', '2026-12-31', 1690],
    ['US-CA', '2027-01-01', 1740],
    ['US-NV', '2026-12-31', 1200],
    ['US-NV', '2027-01-01', 1200],
    ['US-AK', '2027-01-01', 1400],
    ['US-AK', '2027-06-30', 1400],
    ['US-AK', '2027-07-01', 1500],
    ['US-CO', '2026-12-31', 1516],
    ['US-CO', '2027-01-01', 1571],
    ['PR', '2026-12-31', 1050],
    ['PR', '2027-01-01', 1050],
  ])('%s on %s is %i', (code, date, expected) => {
    expect(PayrollEngine.minimumWageOn(JURISDICTION_PRESETS[code]!.minimumWage!, date)).toBe(expected);
  });

  const newYear = {
    ...base,
    payPeriod: { startDate: '2026-12-28', endDate: '2027-01-03' },
    timezone: 'America/Los_Angeles',
    jurisdictionCode: 'US-CA',
  };

  it('applies the new CA rate only to the hours after midnight on New Year\'s Eve', () => {
    // 20:00 Dec 31 -> 04:00 Jan 1 PST at the 2026 rate
    expect(() =>
      uc.execute({
        ...newYear,
        baseRateMinor: 1690,
        entries: [entry('nye', '2027-01-01T04:00:00Z', '2027-01-01T12:00:00Z')],
      }),
    ).toThrow(/on 2027-01-01 is paid \$16\.90\/hr, below the US-CA minimum wage of \$17\.40/);
  });

  it('pays a shift across New Year\'s Eve when it is entered in two parts with each year\'s rate', () => {
    const out = uc.execute({
      ...newYear,
      baseRateMinor: 1690,
      entries: [
        entry('nye-2026', '2027-01-01T04:00:00Z', '2027-01-01T08:00:00Z'),
        { ...entry('nye-2027', '2027-01-01T08:00:00Z', '2027-01-01T12:00:00Z'), rateMinor: 1740 },
      ],
    });
    expect(out.grossPay.minorUnits).toBe(4 * 1690 + 4 * 1740);
  });
});

describe('Overlapping paid time', () => {
  it('rejects PTO that overlaps worked time instead of paying both', () => {
    expect(() =>
      uc.execute({
        ...base,
        timezone: 'America/Los_Angeles',
        jurisdictionCode: 'US-CA',
        entries: [
          entry('work', '2026-07-06T15:00:00Z', '2026-07-06T23:00:00Z'),
          entry('pto', '2026-07-06T19:00:00Z', '2026-07-07T01:00:00Z', 'PTO'),
        ],
      }),
    ).toThrow(/Overlapping WORKED and PTO intervals/);
  });

  it('rejects an unworked holiday nested inside a longer worked shift', () => {
    expect(() =>
      uc.execute({
        ...base,
        timezone: 'UTC',
        jurisdictionCode: 'US-FLSA',
        entries: [
          entry('work', '2026-07-06T08:00:00Z', '2026-07-06T20:00:00Z'),
          entry('hol', '2026-07-06T10:00:00Z', '2026-07-06T12:00:00Z', 'UNWORKED_HOLIDAY'),
        ],
      }),
    ).toThrow(/Overlapping/);
  });

  it('still accepts back-to-back PTO and worked time', () => {
    const out = uc.execute({
      ...base,
      timezone: 'UTC',
      jurisdictionCode: 'US-FLSA',
      entries: [
        entry('pto', '2026-07-06T08:00:00Z', '2026-07-06T12:00:00Z', 'PTO'),
        entry('work', '2026-07-06T12:00:00Z', '2026-07-06T16:00:00Z'),
      ],
    });
    expect(out.grossPay.minorUnits).toBe(16000);
  });
});

describe('Maximum interval length', () => {
  const longShift = entry('long', '2026-07-06T15:00:00Z', '2026-07-12T15:00:00Z');

  it('rejects a single interval longer than 24h by default', () => {
    expect(() =>
      uc.execute({ ...base, timezone: 'UTC', jurisdictionCode: 'US-FLSA', entries: [longShift] }),
    ).toThrow(/longer than the 24h maximum/);
  });

  it('accepts exactly 24h and honors a configured maximum', () => {
    const day = entry('day', '2026-07-06T00:00:00Z', '2026-07-07T00:00:00Z');
    expect(
      uc.execute({ ...base, timezone: 'UTC', jurisdictionCode: 'US-FLSA', entries: [day] })
        .totalWorkedMinutes,
    ).toBe(1440);
    expect(() =>
      uc.execute({
        ...base,
        timezone: 'UTC',
        jurisdictionCode: 'US-FLSA',
        maxIntervalMinutes: 720,
        entries: [day],
      }),
    ).toThrow(/longer than the 12h maximum/);
  });
});

describe('Colorado COMPS 12 consecutive hours', () => {
  const co = (entries: PayrunTimeEntryInput[]) =>
    uc.execute({ ...base, timezone: 'America/Denver', jurisdictionCode: 'US-CO', entries });

  it('pays OT after 12 consecutive hours even when the shift crosses midnight', () => {
    // 18:00 Tue -> 07:00 Wed MDT: 6h + 7h, neither calendar day exceeds 12h
    const out = co([entry('night', '2026-07-08T00:00:00Z', '2026-07-08T13:00:00Z')]);
    expect(out.totalsByCategory.OVERTIME_DAILY).toEqual({ minutes: 60, amountMinor: 3000 });
    expect(out.grossPay.minorUnits).toBe(12 * 2000 + 3000);
    const ot = out.lines.find((l) => l.category === 'OVERTIME_DAILY');
    expect(ot?.ruleId).toBe('CO_CONSECUTIVE_12H_OT');
    expect(ot?.localDate).toBe('2026-07-08');
    expect(out.auditTrail.some((a) => a.ruleId === 'CO_CONSECUTIVE_12H_OT')).toBe(true);
  });

  it('bridges a short meal break without counting it, but resets after a real rest gap', () => {
    // 7h, 30-minute meal, 6h -> 13h worked in one run -> 1h OT
    const withMeal = co([
      entry('a', '2026-07-07T00:00:00Z', '2026-07-07T07:00:00Z'),
      entry('b', '2026-07-07T07:30:00Z', '2026-07-07T13:30:00Z'),
    ]);
    expect(withMeal.totalsByCategory.OVERTIME_DAILY?.minutes).toBe(60);

    // Same hours with a 4h gap: two separate runs, no consecutive-hours OT
    const split = co([
      entry('a', '2026-07-07T00:00:00Z', '2026-07-07T07:00:00Z'),
      entry('b', '2026-07-07T11:00:00Z', '2026-07-07T17:00:00Z'),
    ]);
    expect(split.totalsByCategory.OVERTIME_DAILY).toBeUndefined();
  });

  it('does not double count hours already over 12 in a single workday', () => {
    // 14h inside one calendar day: daily 12h tier already pays 2h OT
    const out = co([entry('day', '2026-07-07T12:00:00Z', '2026-07-08T02:00:00Z')]);
    expect(out.totalsByCategory.OVERTIME_DAILY?.minutes).toBe(120);
    expect(out.grossPay.minorUnits).toBe(12 * 2000 + 2 * 3000);
  });
});
