import { NotImplementedError, type RoundingMode } from '../types.js';

export interface MoneyJSON {
  readonly minorUnits: number;
  readonly currency: string;
  readonly formatted: string;
}

export interface PayCalculationResult {
  readonly amount: Money;
  readonly exactMinorDecimal: string;
}

export class Money {
  private constructor(
    public readonly minorUnits: number,
    public readonly currency: string,
  ) {}

  static fromMinorUnits(_minorUnits: number, _currency = 'USD'): Money {
    throw new NotImplementedError('Money.fromMinorUnits');
  }

  static fromDecimal(
    _amount: string | number,
    _currency = 'USD',
    _roundingMode: RoundingMode = 'HALF_EVEN',
  ): Money {
    throw new NotImplementedError('Money.fromDecimal');
  }

  static zero(_currency = 'USD'): Money {
    throw new NotImplementedError('Money.zero');
  }

  static calculatePay(
    _hourlyRateMinor: number,
    _minutes: number,
    _multiplier: string,
    _roundingMode: RoundingMode,
    _currency = 'USD',
  ): PayCalculationResult {
    throw new NotImplementedError('Money.calculatePay');
  }

  add(_other: Money): Money {
    throw new NotImplementedError('Money.add');
  }

  subtract(_other: Money): Money {
    throw new NotImplementedError('Money.subtract');
  }

  negate(): Money {
    throw new NotImplementedError('Money.negate');
  }

  equals(_other: Money): boolean {
    throw new NotImplementedError('Money.equals');
  }

  isZero(): boolean {
    throw new NotImplementedError('Money.isZero');
  }

  isNegative(): boolean {
    throw new NotImplementedError('Money.isNegative');
  }

  toDecimalString(): string {
    throw new NotImplementedError('Money.toDecimalString');
  }

  toJSON(): MoneyJSON {
    throw new NotImplementedError('Money.toJSON');
  }
}
