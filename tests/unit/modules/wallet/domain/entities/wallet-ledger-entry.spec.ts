import { describe, expect, it } from 'bun:test';
import {
  type CreateLedgerEntryProps,
  WalletLedgerEntry,
} from '../../../../../../src/modules/wallet/domain/entities/wallet-ledger-entry.js';
import { InvalidLedgerEntryError } from '../../../../../../src/modules/wallet/domain/errors/invalid-ledger-entry.error.js';
import { NonPositiveAmountError } from '../../../../../../src/modules/wallet/domain/errors/non-positive-amount.error.js';
import { LedgerDirection } from '../../../../../../src/modules/wallet/domain/value-objects/ledger-direction.js';
import { CurrencyMismatchError } from '../../../../../../src/shared/domain/money/errors/currency-mismatch.error.js';
import { Money } from '../../../../../../src/shared/domain/money/money.js';

function brl(amount: string): Money {
  return Money.from({ amount, currency: 'BRL' });
}

function usd(amount: string): Money {
  return Money.from({ amount, currency: 'USD' });
}

const createdAt = new Date('2026-11-27T12:00:00.000Z');

function debitProps(
  overrides: Partial<CreateLedgerEntryProps> = {},
): CreateLedgerEntryProps {
  return {
    id: 'ledger-entry-1',
    walletId: 'wallet-1',
    transactionId: 'transaction-1',
    direction: LedgerDirection.Debit,
    money: brl('80.00'),
    balanceBefore: brl('100.00'),
    balanceAfter: brl('20.00'),
    walletVersion: 2,
    createdAt,
    ...overrides,
  };
}

function creditProps(
  overrides: Partial<CreateLedgerEntryProps> = {},
): CreateLedgerEntryProps {
  return debitProps({
    direction: LedgerDirection.Credit,
    money: brl('25.00'),
    balanceBefore: brl('20.00'),
    balanceAfter: brl('45.00'),
    ...overrides,
  });
}

function captureError(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }

  throw new Error('Expected the action to throw');
}

describe('WalletLedgerEntry', () => {
  describe('create', () => {
    it('creates a debit entry with every field it received', () => {
      const entry = WalletLedgerEntry.create(debitProps());

      expect(entry.id).toBe('ledger-entry-1');
      expect(entry.walletId).toBe('wallet-1');
      expect(entry.transactionId).toBe('transaction-1');
      expect(entry.direction).toBe(LedgerDirection.Debit);
      expect(entry.money.equals(brl('80.00'))).toBe(true);
      expect(entry.balanceBefore.equals(brl('100.00'))).toBe(true);
      expect(entry.balanceAfter.equals(brl('20.00'))).toBe(true);
      expect(entry.walletVersion).toBe(2);
      expect(entry.createdAt).toEqual(createdAt);
    });

    it('creates a credit entry', () => {
      const entry = WalletLedgerEntry.create(creditProps());

      expect(entry.direction).toBe(LedgerDirection.Credit);
      expect(entry.balanceAfter.equals(brl('45.00'))).toBe(true);
    });

    it('accepts a debit that takes the balance exactly to zero', () => {
      const entry = WalletLedgerEntry.create(
        debitProps({ money: brl('100.00'), balanceAfter: brl('0.00') }),
      );

      expect(entry.balanceAfter.isZero()).toBe(true);
    });

    it('accepts the first version of a wallet', () => {
      expect(
        WalletLedgerEntry.create(creditProps({ walletVersion: 1 }))
          .walletVersion,
      ).toBe(1);
    });

    it.each([
      ['zero', brl('0.00')],
      ['negative', brl('1.00').negate()],
    ])('rejects a %s amount', (_description, money) => {
      expect(() => WalletLedgerEntry.create(debitProps({ money }))).toThrow(
        NonPositiveAmountError,
      );
    });

    it.each([
      ['the balance before', { balanceBefore: usd('100.00') }],
      ['the balance after', { balanceAfter: usd('20.00') }],
    ])(
      'rejects %s in a currency different from the amount',
      (_description, overrides) => {
        expect(() => WalletLedgerEntry.create(debitProps(overrides))).toThrow(
          CurrencyMismatchError,
        );
      },
    );

    it('rejects a debit whose balance after does not match the arithmetic', () => {
      const error = captureError(() =>
        WalletLedgerEntry.create(debitProps({ balanceAfter: brl('20.01') })),
      );

      expect(error).toBeInstanceOf(InvalidLedgerEntryError);
      expect((error as InvalidLedgerEntryError).reason).toBe(
        '100.00 BRL DEBIT 80.00 BRL does not result in 20.01 BRL',
      );
    });

    it('rejects a credit whose balance after does not match the arithmetic', () => {
      expect(() =>
        WalletLedgerEntry.create(creditProps({ balanceAfter: brl('44.99') })),
      ).toThrow(InvalidLedgerEntryError);
    });

    it('rejects an entry recorded with the opposite direction of its balances', () => {
      expect(() =>
        WalletLedgerEntry.create(
          debitProps({ direction: LedgerDirection.Credit }),
        ),
      ).toThrow(InvalidLedgerEntryError);
    });

    it('rejects a debit that leaves the balance negative', () => {
      const error = captureError(() =>
        WalletLedgerEntry.create(
          debitProps({
            balanceBefore: brl('20.00'),
            balanceAfter: brl('60.00').negate(),
          }),
        ),
      );

      expect(error).toBeInstanceOf(InvalidLedgerEntryError);
      expect((error as InvalidLedgerEntryError).reason).toBe(
        'the balance after the entry cannot be negative, but it is -60.00 BRL',
      );
    });

    it.each([
      ['zero', 0],
      ['negative', -1],
      ['fractional', 1.5],
      ['not a number', Number.NaN],
      ['beyond the safe integer range', Number.MAX_SAFE_INTEGER + 1],
    ])('rejects a %s wallet version', (_description, walletVersion) => {
      const error = captureError(() =>
        WalletLedgerEntry.create(debitProps({ walletVersion })),
      );

      expect(error).toBeInstanceOf(InvalidLedgerEntryError);
      expect((error as InvalidLedgerEntryError).reason).toBe(
        `the wallet version must be a positive integer, but it is ${String(walletVersion)}`,
      );
    });
  });

  describe('rehydrate', () => {
    it('rebuilds a stored entry with every field', () => {
      const entry = WalletLedgerEntry.rehydrate(debitProps());

      expect(entry.id).toBe('ledger-entry-1');
      expect(entry.walletId).toBe('wallet-1');
      expect(entry.transactionId).toBe('transaction-1');
      expect(entry.direction).toBe(LedgerDirection.Debit);
      expect(entry.money.equals(brl('80.00'))).toBe(true);
      expect(entry.balanceBefore.equals(brl('100.00'))).toBe(true);
      expect(entry.balanceAfter.equals(brl('20.00'))).toBe(true);
      expect(entry.walletVersion).toBe(2);
      expect(entry.createdAt).toEqual(createdAt);
    });

    it('does not validate again what was already persisted', () => {
      expect(() =>
        WalletLedgerEntry.rehydrate(debitProps({ balanceAfter: brl('1.00') })),
      ).not.toThrow();
    });
  });

  describe('isBalanced', () => {
    it('returns true for a debit whose arithmetic is right', () => {
      expect(WalletLedgerEntry.create(debitProps()).isBalanced()).toBe(true);
    });

    it('returns true for a credit whose arithmetic is right', () => {
      expect(WalletLedgerEntry.create(creditProps()).isBalanced()).toBe(true);
    });

    it('returns false for a rehydrated entry whose arithmetic is wrong', () => {
      expect(
        WalletLedgerEntry.rehydrate(
          debitProps({ balanceAfter: brl('1.00') }),
        ).isBalanced(),
      ).toBe(false);
    });

    it.each([
      ['the balance before', { balanceBefore: usd('100.00') }],
      ['the balance after', { balanceAfter: usd('20.00') }],
    ])(
      'returns false for a rehydrated entry with %s in another currency',
      (_description, overrides) => {
        expect(
          WalletLedgerEntry.rehydrate(debitProps(overrides)).isBalanced(),
        ).toBe(false);
      },
    );
  });

  describe('immutability', () => {
    it('refuses any change to its fields', () => {
      const entry = WalletLedgerEntry.create(debitProps());

      expect(() => {
        Object.assign(entry, { balanceAfter: brl('1000.00') });
      }).toThrow(TypeError);
      expect(entry.balanceAfter.equals(brl('20.00'))).toBe(true);
    });

    it('refuses new fields', () => {
      const entry = WalletLedgerEntry.create(debitProps());

      expect(() => {
        Object.assign(entry, { reversed: true });
      }).toThrow(TypeError);
    });

    it('keeps its own copy of the creation date', () => {
      const receivedDate = new Date(createdAt.getTime());
      const entry = WalletLedgerEntry.create(
        debitProps({ createdAt: receivedDate }),
      );

      receivedDate.setUTCFullYear(2000);

      expect(entry.createdAt).toEqual(createdAt);
    });
  });
});
