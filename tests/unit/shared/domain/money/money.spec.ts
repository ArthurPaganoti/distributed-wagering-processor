import { describe, expect, it } from 'bun:test';
import { CurrencyMismatchError } from '../../../../../src/shared/domain/money/errors/currency-mismatch.error.js';
import { InvalidCurrencyError } from '../../../../../src/shared/domain/money/errors/invalid-currency.error.js';
import { InvalidMoneyAmountError } from '../../../../../src/shared/domain/money/errors/invalid-money-amount.error.js';
import { MoneyAmountOutOfRangeError } from '../../../../../src/shared/domain/money/errors/money-amount-out-of-range.error.js';
import { Money } from '../../../../../src/shared/domain/money/money.js';

function brl(amount: string): Money {
  return Money.from({ amount, currency: 'BRL' });
}

function usd(amount: string): Money {
  return Money.from({ amount, currency: 'USD' });
}

describe('Money', () => {
  describe('from', () => {
    it.each([
      ['25.00', '25.00'],
      ['25', '25.00'],
      ['25.5', '25.50'],
      ['25.05', '25.05'],
      ['0', '0.00'],
      ['0.01', '0.01'],
      ['007.10', '7.10'],
      ['1000000.99', '1000000.99'],
    ])(
      'reads %s and always keeps two decimal places as %s',
      (amount, expectedAmount) => {
        expect(brl(amount).toJSON()).toEqual({
          amount: expectedAmount,
          currency: 'BRL',
        });
      },
    );

    it('keeps the largest supported amount without losing precision', () => {
      expect(brl('999999999999999999.99').toJSON().amount).toBe(
        '999999999999999999.99',
      );
    });

    it.each([
      ['an empty string', ''],
      ['blank spaces', '   '],
      ['surrounding spaces', ' 25.00 '],
      ['NaN', 'NaN'],
      ['Infinity', 'Infinity'],
      ['negative Infinity', '-Infinity'],
      ['scientific notation', '1e3'],
      ['uppercase scientific notation', '2.5E1'],
      ['more than two decimal places', '25.001'],
      ['a negative value', '-25.00'],
      ['an explicit plus sign', '+25.00'],
      ['a trailing decimal point', '25.'],
      ['a leading decimal point', '.50'],
      ['a comma as decimal separator', '25,00'],
      ['thousand separators', '1,000.00'],
      ['letters', 'abc'],
      ['a hexadecimal value', '0x19'],
      ['an underscore separator', '1_000'],
      ['more than eighteen integer digits', '1000000000000000000.00'],
    ])('rejects %s', (_description, amount) => {
      expect(() => brl(amount)).toThrow(InvalidMoneyAmountError);
    });

    it.each([
      ['a number', 25],
      ['undefined', undefined],
      ['null', null],
      ['an object', { value: '25.00' }],
    ])(
      'rejects an amount that is %s instead of a string',
      (_description, amount) => {
        expect(() =>
          Money.from({ amount: amount as unknown as string, currency: 'BRL' }),
        ).toThrow(InvalidMoneyAmountError);
      },
    );

    it.each([
      ['an empty string', ''],
      ['lowercase letters', 'brl'],
      ['two letters', 'BR'],
      ['four letters', 'BRLX'],
      ['digits', '986'],
      ['surrounding spaces', ' BRL '],
    ])('rejects a currency with %s', (_description, currency) => {
      expect(() => Money.from({ amount: '25.00', currency })).toThrow(
        InvalidCurrencyError,
      );
    });

    it('rejects a currency that is not a string', () => {
      expect(() =>
        Money.from({ amount: '25.00', currency: 986 as unknown as string }),
      ).toThrow(InvalidCurrencyError);
    });
  });

  describe('rounding policy', () => {
    it.each(['25.005', '25.994', '25.995', '25.999', '0.001'])(
      'rejects %s instead of rounding it to two decimal places',
      (amount) => {
        expect(() => brl(amount)).toThrow(InvalidMoneyAmountError);
      },
    );

    it('keeps every operation exact so no result ever needs rounding', () => {
      let total = Money.zero('BRL');

      for (let iteration = 0; iteration < 1000; iteration += 1) {
        total = total.add(brl('0.01'));
      }

      expect(total.toJSON().amount).toBe('10.00');
    });
  });

  describe('zero', () => {
    it('creates zero in the given currency', () => {
      expect(Money.zero('BRL').toJSON()).toEqual({
        amount: '0.00',
        currency: 'BRL',
      });
    });

    it('rejects an invalid currency', () => {
      expect(() => Money.zero('real')).toThrow(InvalidCurrencyError);
    });
  });

  describe('add', () => {
    it('adds two amounts of the same currency', () => {
      expect(brl('100.00').add(brl('25.50')).toJSON().amount).toBe('125.50');
    });

    it('adds without the rounding errors of floating point numbers', () => {
      expect(brl('0.10').add(brl('0.20')).toJSON().amount).toBe('0.30');
    });

    it('carries cents into whole units', () => {
      expect(brl('0.99').add(brl('0.01')).toJSON().amount).toBe('1.00');
    });

    it('goes beyond the largest safe javascript integer without losing precision', () => {
      expect(
        brl('99999999999999999.99').add(brl('900000000000000000.00')).toJSON()
          .amount,
      ).toBe('999999999999999999.99');
    });

    it('rejects a result above the largest amount the database can store', () => {
      expect(() => brl('999999999999999999.99').add(brl('0.01'))).toThrow(
        MoneyAmountOutOfRangeError,
      );
    });

    it('rejects amounts in different currencies', () => {
      expect(() => brl('10.00').add(usd('10.00'))).toThrow(
        CurrencyMismatchError,
      );
    });
  });

  describe('subtract', () => {
    it('subtracts two amounts of the same currency', () => {
      expect(brl('100.00').subtract(brl('80.00')).toJSON().amount).toBe(
        '20.00',
      );
    });

    it('subtracts without the rounding errors of floating point numbers', () => {
      expect(brl('0.30').subtract(brl('0.10')).toJSON().amount).toBe('0.20');
    });

    it('reaches exactly zero', () => {
      expect(brl('80.00').subtract(brl('80.00')).isZero()).toBe(true);
    });

    it('reaches the most negative amount the database can store', () => {
      expect(
        Money.zero('BRL').subtract(brl('999999999999999999.99')).toJSON()
          .amount,
      ).toBe('-999999999999999999.99');
    });

    it('rejects a result below the most negative amount the database can store', () => {
      expect(() =>
        Money.zero('BRL')
          .subtract(brl('999999999999999999.99'))
          .subtract(brl('0.01')),
      ).toThrow(MoneyAmountOutOfRangeError);
    });

    it('produces a negative amount when the result goes below zero', () => {
      const result = brl('20.00').subtract(brl('80.00'));

      expect(result.isNegative()).toBe(true);
      expect(result.toJSON().amount).toBe('-60.00');
    });

    it('rejects amounts in different currencies', () => {
      expect(() => brl('10.00').subtract(usd('10.00'))).toThrow(
        CurrencyMismatchError,
      );
    });
  });

  describe('negate', () => {
    it('turns a positive amount into a negative one', () => {
      expect(brl('25.00').negate().toJSON().amount).toBe('-25.00');
    });

    it('turns a negative amount back into a positive one', () => {
      expect(brl('25.00').negate().negate().toJSON().amount).toBe('25.00');
    });

    it('keeps zero as zero', () => {
      expect(Money.zero('BRL').negate().toJSON().amount).toBe('0.00');
    });

    it('keeps the currency', () => {
      expect(usd('1.00').negate().currency).toBe('USD');
    });

    it('formats negative amounts below one unit with a leading zero', () => {
      expect(brl('0.05').negate().toJSON().amount).toBe('-0.05');
    });
  });

  describe('sign checks', () => {
    it.each([
      ['zero', Money.zero('BRL'), true, false, false],
      ['a positive amount', brl('0.01'), false, true, false],
      ['a negative amount', brl('0.01').negate(), false, false, true],
    ])(
      'classifies %s',
      (
        _description,
        money,
        expectedZero,
        expectedPositive,
        expectedNegative,
      ) => {
        expect(money.isZero()).toBe(expectedZero);
        expect(money.isPositive()).toBe(expectedPositive);
        expect(money.isNegative()).toBe(expectedNegative);
      },
    );
  });

  describe('isLessThan', () => {
    it('returns true when the amount is smaller', () => {
      expect(brl('79.99').isLessThan(brl('80.00'))).toBe(true);
    });

    it('returns false when the amounts are equal', () => {
      expect(brl('80.00').isLessThan(brl('80.00'))).toBe(false);
    });

    it('returns false when the amount is larger', () => {
      expect(brl('80.01').isLessThan(brl('80.00'))).toBe(false);
    });

    it('compares negative amounts', () => {
      expect(brl('1.00').negate().isLessThan(Money.zero('BRL'))).toBe(true);
    });

    it('rejects amounts in different currencies', () => {
      expect(() => brl('10.00').isLessThan(usd('20.00'))).toThrow(
        CurrencyMismatchError,
      );
    });
  });

  describe('equals', () => {
    it('returns true for the same amount and currency', () => {
      expect(brl('25.00').equals(brl('25'))).toBe(true);
    });

    it('returns false for a different amount', () => {
      expect(brl('25.00').equals(brl('25.01'))).toBe(false);
    });

    it('returns false for the same amount in a different currency', () => {
      expect(brl('25.00').equals(usd('25.00'))).toBe(false);
    });
  });

  describe('immutability', () => {
    it('never changes the original instances when operating on them', () => {
      const balance = brl('100.00');
      const bet = brl('80.00');

      balance.add(bet);
      balance.subtract(bet);
      balance.negate();

      expect(balance.toJSON().amount).toBe('100.00');
      expect(bet.toJSON().amount).toBe('80.00');
    });

    it('returns a new instance from every operation', () => {
      const balance = brl('100.00');

      expect(balance.add(Money.zero('BRL'))).not.toBe(balance);
      expect(balance.subtract(Money.zero('BRL'))).not.toBe(balance);
      expect(balance.negate()).not.toBe(balance);
    });
  });

  describe('serialization', () => {
    it('serializes to the contract format with a decimal string', () => {
      expect(JSON.stringify({ money: brl('25') })).toBe(
        '{"money":{"amount":"25.00","currency":"BRL"}}',
      );
    });

    it('reads back exactly what it serialized', () => {
      const original = brl('1234.56');

      expect(Money.from(original.toJSON()).equals(original)).toBe(true);
    });

    it('describes itself with the amount and the currency', () => {
      expect(brl('25.5').toString()).toBe('25.50 BRL');
    });

    it('describes a negative amount with its sign', () => {
      expect(brl('25.5').negate().toString()).toBe('-25.50 BRL');
    });
  });
});

describe('amount', () => {
  it('is the amount with two decimal places, the same as in toJSON', () => {
    const money = Money.from({ amount: '25', currency: 'BRL' });

    expect(money.amount).toBe('25.00');
    expect(money.amount).toBe(money.toJSON().amount);
  });

  it('keeps the sign of a negative amount', () => {
    expect(
      Money.from({ amount: '0.05', currency: 'BRL' }).negate().amount,
    ).toBe('-0.05');
  });
});
