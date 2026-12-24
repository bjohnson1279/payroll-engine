import { describe, expect, it } from 'vitest';
import { listRates } from '../../src/infrastructure/ratesCli.js';

describe('Rates list', () => {
  it('shows the newest rate of every employer size, its date, its end and its source', () => {
    const lines = listRates().split('\n');
    const novato = lines.filter((l) => l.startsWith('US-CA-NOVATO\t'));
    expect(novato).toHaveLength(3);
    expect(novato[2]).toMatch(/^US-CA-NOVATO\t100\+ employees\t\$\d+\.\d{2} from \d{4}-01-01\tknown through \d{4}-12-31\thttps:/);
    expect(lines.some((l) => l.startsWith('US-FLSA\tall employers\t$7.25 from 2009-07-24\t'))).toBe(true);
  });

  it('shows the minimum salary for exempt employees', () => {
    const lines = listRates().split('\n');
    expect(lines.filter((l) => l.includes('\texempt salary\t'))).toHaveLength(6);
    expect(lines.some((l) => l.startsWith('US-CA\texempt salary\t$1392.00 a week from 2027-01-01\t'))).toBe(true);
    expect(
      lines.some((l) => l.startsWith('US-CA\texempt salary, computer professionals\t$2444.39 a week from 2027-01-01\t')),
    ).toBe(true);
  });
});
