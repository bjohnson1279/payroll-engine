import { Decimal } from 'decimal.js';
import { DomainValidationError, type RoundingMode } from '../types.js';

export interface MoneyJSON {
  readonly minorUnits: number;
  readonly currency: string;
  readonly formatted: string;
}

export interface PayCalculationResult {
  readonly amount: Money;
  readonly exactMinorDecimal: string;
}

function toDecimalRounding(mode: RoundingMode): Decimal.Rounding {
  return mode === 'HALF_EVEN' ? Decimal.ROUND_HALF_EVEN : Decimal.ROUND_HALF_UP;
}

export class Money {
  private constructor(
    public readonly minorUnits: number,
    public readonly currency: string,
  ) {}

  static fromMinorUnits(minorUnits: number, currency = 'USD'): Money {
    if (!Number.isInteger(minorUnits) || !Number.isSafeInteger(minorUnits)) {
      throw new DomainValidationError(
        `Money minorUnits must be a safe integer, received: ${minorUnits}`,
      );
    }
    const normalizedCurrency = currency.trim().toUpperCase();
    if (!normalizedCurrency || normalizedCurrency.length !== 3) {
      throw new DomainValidationError(
        `Currency must be a 3-letter ISO code, received: "${currency}"`,
      );
    }
    return new Money(Object.is(minorUnits, -0) ? 0 : minorUnits, normalizedCurrency);
  }

  static fromDecimal(
    amount: string | number,
    currency = 'USD',
    roundingMode: RoundingMode = 'HALF_EVEN',
  ): Money {
    let dec: Decimal;
    try {
      dec = new Decimal(amount);
    } catch {
      throw new DomainValidationError(`Invalid decimal amount: ${String(amount)}`);
    }
    if (!dec.isFinite()) {
      throw new DomainValidationError(`Amount must be finite: ${String(amount)}`);
    }
    const minor = dec
      .mul(100)
      .toDecimalPlaces(0, toDecimalRounding(roundingMode))
      .toNumber();
    return Money.fromMinorUnits(minor, currency);
  }

  static zero(currency = 'USD'): Money {
    return Money.fromMinorUnits(0, currency);
  }

  static calculatePay(
    hourlyRateMinor: number,
    minutes: number,
    multiplier: string,
    roundingMode: RoundingMode,
    currency = 'USD',
  ): PayCalculationResult {
    if (!Number.isInteger(hourlyRateMinor) || hourlyRateMinor < 0) {
      throw new DomainValidationError(
        `hourlyRateMinor must be a non-negative integer, received: ${hourlyRateMinor}`,
      );
    }
    if (!Number.isFinite(minutes) || minutes < 0) {
      throw new DomainValidationError(
        `minutes must be a finite non-negative number, received: ${minutes}`,
      );
    }
    let multDec: Decimal;
    try {
      multDec = new Decimal(multiplier);
    } catch {
      throw new DomainValidationError(`Invalid multiplier: "${multiplier}"`);
    }
    if (!multDec.isFinite()) {
      throw new DomainValidationError(`Multiplier must be finite: "${multiplier}"`);
    }

    // Multiply before dividing by 60 to preserve exact decimals (e.g., 1999 * 20 * 1.5 / 60 = 999.5)
    const exactMinor = new Decimal(hourlyRateMinor).mul(minutes).mul(multDec).div(60);
    const roundedMinor = exactMinor
      .toDecimalPlaces(0, toDecimalRounding(roundingMode))
      .toNumber();

    return {
      amount: Money.fromMinorUnits(roundedMinor, currency),
      exactMinorDecimal: exactMinor.toString(),
    };
  }

  private assertSameCurrency(other: Money): void {
    if (this.currency !== other.currency) {
      throw new DomainValidationError(
        `Currency mismatch: cannot combine ${this.currency} with ${other.currency}`,
      );
    }
  }

  add(other: Money): Money {
    this.assertSameCurrency(other);
    return Money.fromMinorUnits(this.minorUnits + other.minorUnits, this.currency);
  }

  subtract(other: Money): Money {
    this.assertSameCurrency(other);
    return Money.fromMinorUnits(this.minorUnits - other.minorUnits, this.currency);
  }

  negate(): Money {
    return Money.fromMinorUnits(-this.minorUnits, this.currency);
  }

  equals(other: Money): boolean {
    return this.currency === other.currency && this.minorUnits === other.minorUnits;
  }

  isZero(): boolean {
    return this.minorUnits === 0;
  }

  isNegative(): boolean {
    return this.minorUnits < 0;
  }

  toDecimalString(): string {
    const sign = this.minorUnits < 0 ? '-' : '';
    const abs = Math.abs(this.minorUnits);
    const major = Math.floor(abs / 100);
    const minor = abs % 100;
    return `${sign}${major}.${minor.toString().padStart(2, '0')}`;
  }

  toJSON(): MoneyJSON {
    return {
      minorUnits: this.minorUnits,
      currency: this.currency,
      formatted: this.toDecimalString(),
    };
  }
}
