import { describe, expect, it } from 'bun:test';
import {
  moneyFromColumns,
  optionalMoneyFromColumns,
} from '../../../../../infrastructure/database/mappers/money-columns.js';
import { Money } from '../../../../../src/shared/domain/money/money.js';

describe('moneyFromColumns', () => {
  it('rebuilds the money from the amount and currency columns', () => {
    expect(
      moneyFromColumns('975.00', 'BRL').equals(
        Money.from({ amount: '975.00', currency: 'BRL' }),
      ),
    ).toBe(true);
  });
});

describe('optionalMoneyFromColumns', () => {
  it('rebuilds money that exists', () => {
    expect(optionalMoneyFromColumns('1.00', 'BRL')?.toString()).toBe(
      '1.00 BRL',
    );
  });

  it.each([null, undefined])('has no money for %p', (amount) => {
    expect(optionalMoneyFromColumns(amount, 'BRL')).toBeUndefined();
  });
});
