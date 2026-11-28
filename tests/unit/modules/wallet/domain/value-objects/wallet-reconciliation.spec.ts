import { describe, expect, it } from 'bun:test';
import { InvalidCheckedEntriesError } from '../../../../../../src/modules/wallet/domain/errors/invalid-checked-entries.error.js';
import { WalletReconciliation } from '../../../../../../src/modules/wallet/domain/value-objects/wallet-reconciliation.js';
import { Money } from '../../../../../../src/shared/domain/money/money.js';

function brl(amount: string): Money {
  return Money.from({ amount, currency: 'BRL' });
}

function reconciliation(stored: Money, calculated: Money, checkedEntries = 3) {
  return WalletReconciliation.of({
    walletId: 'wallet-1',
    storedBalance: stored,
    calculatedBalance: calculated,
    checkedEntries,
  });
}

describe('WalletReconciliation', () => {
  it('is consistent when the stored balance equals the one rebuilt from the ledger', () => {
    const result = reconciliation(brl('975.00'), brl('975.00'), 42);

    expect(result.isConsistent()).toBe(true);
    expect(result.difference.equals(brl('0.00'))).toBe(true);
    expect(result.walletId).toBe('wallet-1');
    expect(result.storedBalance.equals(brl('975.00'))).toBe(true);
    expect(result.calculatedBalance.equals(brl('975.00'))).toBe(true);
    expect(result.checkedEntries).toBe(42);
  });

  it('reports the stored balance minus the calculated one when they differ', () => {
    const above = reconciliation(brl('110.00'), brl('100.00'));
    const below = reconciliation(brl('90.00'), brl('100.00'));

    expect(above.isConsistent()).toBe(false);
    expect(above.difference.toString()).toBe('10.00 BRL');
    expect(below.isConsistent()).toBe(false);
    expect(below.difference.toString()).toBe('-10.00 BRL');
  });

  it('accepts a calculated balance below zero, which only a broken ledger can give', () => {
    const result = reconciliation(
      brl('0.00'),
      brl('0.00').subtract(brl('5.00')),
    );

    expect(result.isConsistent()).toBe(false);
    expect(result.difference.toString()).toBe('5.00 BRL');
  });

  it('accepts a wallet without entries', () => {
    expect(reconciliation(brl('0.00'), brl('0.00'), 0).isConsistent()).toBe(
      true,
    );
  });

  it.each([-1, 1.5, Number.NaN])(
    'refuses %p checked entries',
    (checkedEntries) => {
      expect(() =>
        reconciliation(brl('1.00'), brl('1.00'), checkedEntries),
      ).toThrow(InvalidCheckedEntriesError);
    },
  );
});
