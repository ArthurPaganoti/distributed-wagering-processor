import { describe, expect, it } from 'bun:test';
import { CurrencyMismatchError } from '../../../../../../src/shared/domain/money/errors/currency-mismatch.error.js';
import { InvalidCurrencyError } from '../../../../../../src/shared/domain/money/errors/invalid-currency.error.js';
import { InvalidMoneyAmountError } from '../../../../../../src/shared/domain/money/errors/invalid-money-amount.error.js';
import { MoneyAmountOutOfRangeError } from '../../../../../../src/shared/domain/money/errors/money-amount-out-of-range.error.js';
import { DomainError } from '../../../../../../src/shared/errors/domain.error.js';

describe('InvalidMoneyAmountError', () => {
  it('carries a stable code and the amount it received', () => {
    const error = new InvalidMoneyAmountError('25.001');

    expect(error.code).toBe('INVALID_AMOUNT');
    expect(error.receivedAmount).toBe('25.001');
    expect(error.message).toBe(
      'Invalid amount "25.001": expected a non-negative decimal string with up to 2 decimal places, such as "25.00"',
    );
  });

  it('describes an amount that cannot be written as json', () => {
    const error = new InvalidMoneyAmountError(undefined);

    expect(error.message).toStartWith('Invalid amount undefined:');
  });

  it('is a domain error with its own name', () => {
    const error = new InvalidMoneyAmountError('abc');

    expect(error).toBeInstanceOf(DomainError);
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('InvalidMoneyAmountError');
  });
});

describe('InvalidCurrencyError', () => {
  it('carries a stable code and the currency it received', () => {
    const error = new InvalidCurrencyError('brl');

    expect(error.code).toBe('INVALID_CURRENCY');
    expect(error.receivedCurrency).toBe('brl');
    expect(error.message).toBe(
      'Invalid currency "brl": expected an ISO-4217 code with three uppercase letters, such as "BRL"',
    );
  });

  it('describes a currency that cannot be written as json', () => {
    const error = new InvalidCurrencyError(undefined);

    expect(error.message).toStartWith('Invalid currency undefined:');
  });

  it('is a domain error with its own name', () => {
    const error = new InvalidCurrencyError('brl');

    expect(error).toBeInstanceOf(DomainError);
    expect(error.name).toBe('InvalidCurrencyError');
  });
});

describe('CurrencyMismatchError', () => {
  it('carries a stable code and both currencies', () => {
    const error = new CurrencyMismatchError('BRL', 'USD');

    expect(error.code).toBe('CURRENCY_MISMATCH');
    expect(error.expectedCurrency).toBe('BRL');
    expect(error.receivedCurrency).toBe('USD');
    expect(error.message).toBe(
      'Currency mismatch: expected BRL but received USD',
    );
  });

  it('is a domain error with its own name', () => {
    const error = new CurrencyMismatchError('BRL', 'USD');

    expect(error).toBeInstanceOf(DomainError);
    expect(error.name).toBe('CurrencyMismatchError');
  });
});

describe('MoneyAmountOutOfRangeError', () => {
  it('carries a stable code and the amount that went out of range', () => {
    const error = new MoneyAmountOutOfRangeError('1000000000000000000.00');

    expect(error.code).toBe('AMOUNT_OUT_OF_RANGE');
    expect(error.resultingAmount).toBe('1000000000000000000.00');
    expect(error.message).toBe(
      'The amount 1000000000000000000.00 is out of range: amounts go up to 999999999999999999.99 in either direction',
    );
  });

  it('is a domain error with its own name', () => {
    const error = new MoneyAmountOutOfRangeError('1000000000000000000.00');

    expect(error).toBeInstanceOf(DomainError);
    expect(error.name).toBe('MoneyAmountOutOfRangeError');
  });
});
