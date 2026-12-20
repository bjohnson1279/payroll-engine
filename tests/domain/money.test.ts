import { describe, expect, it } from 'vitest';
import { DomainValidationError, Money } from '../../src/domain/index.js';

describe('Money value object', () => {
  it('stores integer minor units and formats exact decimal strings', () => {
    const m = Money.fromMinorUnits(2550, 'USD');
    expect(m.minorUnits).toBe(2550);
    expect(m.currency).toBe('USD');
    expect(m.toDecimalString()).toBe('25.50');
  });

  it('rejects non-integer minor units', () => {
    expect(() => Money.fromMinorUnits(12.5, 'USD')).toThrow(DomainValidationError);
  });

  it('rejects arithmetic across mismatched currencies', () => {
    const usd = Money.fromMinorUnits(1000, 'USD');
    const cad = Money.fromMinorUnits(1000, 'CAD');
    expect(() => usd.add(cad)).toThrow(DomainValidationError);
    expect(() => usd.subtract(cad)).toThrow(DomainValidationError);
  });

  it('applies HALF_EVEN vs HALF_UP rounding deterministically on half-cent boundaries', () => {
    // $20.01/hr * 30m * 1.0 = 1000.5 cents
    // HALF_EVEN rounds 1000.5 -> 1000 (even); HALF_UP rounds 1000.5 -> 1001
    const evenRes = Money.calculatePay(2001, 30, '1.0', 'HALF_EVEN', 'USD');
    const upRes = Money.calculatePay(2001, 30, '1.0', 'HALF_UP', 'USD');
    expect(evenRes.exactMinorDecimal).toBe('1000.5');
    expect(evenRes.amount.minorUnits).toBe(1000);
    expect(upRes.amount.minorUnits).toBe(1001);

    // $20.03/hr * 30m * 1.0 = 1001.5 cents
    // HALF_EVEN rounds 1001.5 -> 1002 (even)
    const evenOddRes = Money.calculatePay(2003, 30, '1.0', 'HALF_EVEN', 'USD');
    expect(evenOddRes.amount.minorUnits).toBe(1002);
  });

  it('avoids IEEE-754 floating-point drift on repeating decimals', () => {
    // $19.99/hr * 20m * 1.5 = 1999 * (1/3) * 1.5 = 999.5 cents exactly
    const res = Money.calculatePay(1999, 20, '1.5', 'HALF_UP', 'USD');
    expect(res.exactMinorDecimal).toBe('999.5');
    expect(res.amount.minorUnits).toBe(1000);
  });
});
