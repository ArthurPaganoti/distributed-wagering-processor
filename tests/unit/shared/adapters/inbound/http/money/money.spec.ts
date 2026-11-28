import { describe, expect, it } from 'bun:test';
import {
  toMoneyResponse,
  toOptionalMoneyResponse,
} from '../../../../../../../src/shared/adapters/inbound/http/money/money.response.js';
import {
  moneyFromRequest,
  moneySchema,
} from '../../../../../../../src/shared/adapters/inbound/http/money/money.schema.js';
import { InvalidMoneyAmountError } from '../../../../../../../src/shared/domain/money/errors/invalid-money-amount.error.js';
import { Money } from '../../../../../../../src/shared/domain/money/money.js';

describe('moneySchema', () => {
  it('accepts an amount and a currency as text', () => {
    expect(
      moneySchema.safeParse({ amount: '25.00', currency: 'BRL' }).success,
    ).toBe(true);
  });

  it.each([
    ['a numeric amount', { amount: 25, currency: 'BRL' }],
    ['a missing currency', { amount: '25.00' }],
    ['an extra field', { amount: '25.00', currency: 'BRL', cents: 2500 }],
  ])('refuses %s', (_description, value) => {
    expect(moneySchema.safeParse(value).success).toBe(false);
  });
});

describe('moneyFromRequest', () => {
  it('builds the money of the request', () => {
    expect(
      moneyFromRequest({ amount: '25', currency: 'BRL' }).equals(
        Money.from({ amount: '25.00', currency: 'BRL' }),
      ),
    ).toBe(true);
  });

  it('lets the money refuse an invalid amount', () => {
    expect(() =>
      moneyFromRequest({ amount: '1.001', currency: 'BRL' }),
    ).toThrow(InvalidMoneyAmountError);
  });
});

describe('toMoneyResponse', () => {
  it('writes the amount with two decimal places and the currency', () => {
    expect(
      toMoneyResponse(Money.from({ amount: '5', currency: 'BRL' })),
    ).toEqual({ amount: '5.00', currency: 'BRL' });
  });
});

describe('toOptionalMoneyResponse', () => {
  it('writes money that exists', () => {
    expect(
      toOptionalMoneyResponse(Money.from({ amount: '5', currency: 'BRL' })),
    ).toEqual({ amount: '5.00', currency: 'BRL' });
  });

  it('writes null when there is no money', () => {
    expect(toOptionalMoneyResponse(undefined)).toBeNull();
  });
});
