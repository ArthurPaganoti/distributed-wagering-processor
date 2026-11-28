import { CurrencyMismatchError } from './errors/currency-mismatch.error.js';
import { InvalidCurrencyError } from './errors/invalid-currency.error.js';
import { InvalidMoneyAmountError } from './errors/invalid-money-amount.error.js';
import { MoneyAmountOutOfRangeError } from './errors/money-amount-out-of-range.error.js';

export interface MoneyProps {
  readonly amount: string;
  readonly currency: string;
}

const amountPattern = /^(\d{1,18})(?:\.(\d{1,2}))?$/;
const currencyPattern = /^[A-Z]{3}$/;
const minorUnitsPerMajorUnit = 100n;
const maximumMinorUnits = 99999999999999999999n;

export class Money {
  private constructor(
    private readonly minorUnits: bigint,
    readonly currency: string,
  ) {
    if (minorUnits > maximumMinorUnits || minorUnits < -maximumMinorUnits) {
      throw new MoneyAmountOutOfRangeError(this.formatAmount());
    }
  }

  static from(props: MoneyProps): Money {
    return new Money(
      Money.parseAmount(props.amount),
      Money.parseCurrency(props.currency),
    );
  }

  static zero(currency: string): Money {
    return new Money(0n, Money.parseCurrency(currency));
  }

  add(other: Money): Money {
    this.assertSameCurrency(other);
    return new Money(this.minorUnits + other.minorUnits, this.currency);
  }

  subtract(other: Money): Money {
    this.assertSameCurrency(other);
    return new Money(this.minorUnits - other.minorUnits, this.currency);
  }

  negate(): Money {
    return new Money(-this.minorUnits, this.currency);
  }

  isZero(): boolean {
    return this.minorUnits === 0n;
  }

  isPositive(): boolean {
    return this.minorUnits > 0n;
  }

  isNegative(): boolean {
    return this.minorUnits < 0n;
  }

  isLessThan(other: Money): boolean {
    this.assertSameCurrency(other);
    return this.minorUnits < other.minorUnits;
  }

  equals(other: Money): boolean {
    return (
      this.currency === other.currency && this.minorUnits === other.minorUnits
    );
  }

  toJSON(): MoneyProps {
    return { amount: this.formatAmount(), currency: this.currency };
  }

  toString(): string {
    return `${this.formatAmount()} ${this.currency}`;
  }

  private assertSameCurrency(other: Money): void {
    if (other.currency !== this.currency) {
      throw new CurrencyMismatchError(this.currency, other.currency);
    }
  }

  private formatAmount(): string {
    const sign = this.minorUnits < 0n ? '-' : '';
    const absoluteMinorUnits =
      this.minorUnits < 0n ? -this.minorUnits : this.minorUnits;
    const wholeUnits = absoluteMinorUnits / minorUnitsPerMajorUnit;
    const cents = (absoluteMinorUnits % minorUnitsPerMajorUnit)
      .toString()
      .padStart(2, '0');
    return `${sign}${wholeUnits.toString()}.${cents}`;
  }

  private static parseAmount(amount: unknown): bigint {
    if (typeof amount !== 'string') {
      throw new InvalidMoneyAmountError(amount);
    }
    const match = amountPattern.exec(amount);
    if (!match) {
      throw new InvalidMoneyAmountError(amount);
    }
    const wholeUnits = BigInt(match[1] ?? '0');
    const cents = BigInt((match[2] ?? '').padEnd(2, '0'));
    return wholeUnits * minorUnitsPerMajorUnit + cents;
  }

  private static parseCurrency(currency: unknown): string {
    if (typeof currency !== 'string' || !currencyPattern.test(currency)) {
      throw new InvalidCurrencyError(currency);
    }
    return currency;
  }
}
