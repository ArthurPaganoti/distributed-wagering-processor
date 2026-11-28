import { Money } from '../../../src/shared/domain/money/money.js';

export function moneyFromColumns(amount: string, currency: string): Money {
  return Money.from({ amount, currency });
}

export function optionalMoneyFromColumns(
  amount: string | null | undefined,
  currency: string,
): Money | undefined {
  if (amount === null || amount === undefined) {
    return undefined;
  }

  return moneyFromColumns(amount, currency);
}
