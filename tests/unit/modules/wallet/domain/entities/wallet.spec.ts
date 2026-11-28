import { describe, expect, it } from 'bun:test';
import {
  type OpenWalletProps,
  Wallet,
  type WalletMovement,
  type WalletState,
} from '../../../../../../src/modules/wallet/domain/entities/wallet.js';
import { InsufficientFundsError } from '../../../../../../src/modules/wallet/domain/errors/insufficient-funds.error.js';
import { NegativeInitialBalanceError } from '../../../../../../src/modules/wallet/domain/errors/negative-initial-balance.error.js';
import { NonPositiveAmountError } from '../../../../../../src/modules/wallet/domain/errors/non-positive-amount.error.js';
import { OpeningMovementRequiredError } from '../../../../../../src/modules/wallet/domain/errors/opening-movement-required.error.js';
import { LedgerDirection } from '../../../../../../src/modules/wallet/domain/value-objects/ledger-direction.js';
import { CurrencyMismatchError } from '../../../../../../src/shared/domain/money/errors/currency-mismatch.error.js';
import { MoneyAmountOutOfRangeError } from '../../../../../../src/shared/domain/money/errors/money-amount-out-of-range.error.js';
import { Money } from '../../../../../../src/shared/domain/money/money.js';

function brl(amount: string): Money {
  return Money.from({ amount, currency: 'BRL' });
}

function usd(amount: string): Money {
  return Money.from({ amount, currency: 'USD' });
}

const openedAt = new Date('2026-11-27T12:00:00.000Z');

function openProps(overrides: Partial<OpenWalletProps> = {}): OpenWalletProps {
  return {
    id: 'wallet-1',
    playerId: 'player-1',
    initialBalance: brl('100.00'),
    openedAt,
    openingMovement: {
      ledgerEntryId: 'ledger-entry-opening',
      transactionId: 'transaction-opening',
    },
    ...overrides,
  };
}

function openWallet(initialBalance = brl('100.00')): Wallet {
  return Wallet.open(openProps({ initialBalance })).wallet;
}

function movement(sequence: number): WalletMovement {
  return {
    ledgerEntryId: `ledger-entry-${String(sequence)}`,
    transactionId: `transaction-${String(sequence)}`,
    occurredAt: new Date(openedAt.getTime() + sequence * 1000),
  };
}

function captureError(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }

  throw new Error('Expected the action to throw');
}

describe('Wallet', () => {
  describe('open', () => {
    it('opens a wallet at version 1 with the initial balance', () => {
      const { wallet } = Wallet.open(openProps());

      expect(wallet.id).toBe('wallet-1');
      expect(wallet.playerId).toBe('player-1');
      expect(wallet.currency).toBe('BRL');
      expect(wallet.balance.equals(brl('100.00'))).toBe(true);
      expect(wallet.version).toBe(1);
      expect(wallet.createdAt).toEqual(openedAt);
      expect(wallet.updatedAt).toEqual(openedAt);
    });

    it('takes the currency from the initial balance', () => {
      expect(
        Wallet.open(openProps({ initialBalance: usd('10.00') })).wallet
          .currency,
      ).toBe('USD');
    });

    it('returns an opening credit entry for a positive initial balance', () => {
      const { openingEntry } = Wallet.open(openProps());

      expect(openingEntry).toBeDefined();
      expect(openingEntry?.id).toBe('ledger-entry-opening');
      expect(openingEntry?.walletId).toBe('wallet-1');
      expect(openingEntry?.transactionId).toBe('transaction-opening');
      expect(openingEntry?.direction).toBe(LedgerDirection.Credit);
      expect(openingEntry?.money.equals(brl('100.00'))).toBe(true);
      expect(openingEntry?.balanceBefore.equals(brl('0.00'))).toBe(true);
      expect(openingEntry?.balanceAfter.equals(brl('100.00'))).toBe(true);
      expect(openingEntry?.walletVersion).toBe(1);
      expect(openingEntry?.createdAt).toEqual(openedAt);
      expect(openingEntry?.isBalanced()).toBe(true);
    });

    it('opens a wallet with zero balance without any ledger entry', () => {
      const { wallet, openingEntry } = Wallet.open(
        openProps({ initialBalance: brl('0.00'), openingMovement: undefined }),
      );

      expect(wallet.balance.isZero()).toBe(true);
      expect(wallet.version).toBe(1);
      expect(openingEntry).toBeUndefined();
    });

    it('ignores the opening movement when the initial balance is zero', () => {
      expect(
        Wallet.open(openProps({ initialBalance: brl('0.00') })).openingEntry,
      ).toBeUndefined();
    });

    it('rejects a negative initial balance', () => {
      const error = captureError(() =>
        Wallet.open(openProps({ initialBalance: brl('1.00').negate() })),
      );

      expect(error).toBeInstanceOf(NegativeInitialBalanceError);
      expect(
        (error as NegativeInitialBalanceError).receivedBalance.toString(),
      ).toBe('-1.00 BRL');
    });

    it('rejects a positive initial balance without an opening movement', () => {
      const error = captureError(() =>
        Wallet.open(openProps({ openingMovement: undefined })),
      );

      expect(error).toBeInstanceOf(OpeningMovementRequiredError);
      expect((error as OpeningMovementRequiredError).walletId).toBe('wallet-1');
    });

    it('keeps its own copy of the opening date', () => {
      const receivedDate = new Date(openedAt.getTime());
      const { wallet } = Wallet.open(openProps({ openedAt: receivedDate }));

      receivedDate.setUTCFullYear(2000);

      expect(wallet.createdAt).toEqual(openedAt);
      expect(wallet.updatedAt).toEqual(openedAt);
    });
  });

  describe('rehydrate', () => {
    const state: WalletState = {
      id: 'wallet-1',
      playerId: 'player-1',
      currency: 'BRL',
      balance: brl('975.00'),
      version: 7,
      createdAt: openedAt,
      updatedAt: new Date('2026-11-28T08:30:00.000Z'),
    };

    it('rebuilds a stored wallet with every field', () => {
      const wallet = Wallet.rehydrate(state);

      expect(wallet.id).toBe('wallet-1');
      expect(wallet.playerId).toBe('player-1');
      expect(wallet.currency).toBe('BRL');
      expect(wallet.balance.equals(brl('975.00'))).toBe(true);
      expect(wallet.version).toBe(7);
      expect(wallet.createdAt).toEqual(openedAt);
      expect(wallet.updatedAt).toEqual(new Date('2026-11-28T08:30:00.000Z'));
    });

    it('continues the version from the stored one', () => {
      const wallet = Wallet.rehydrate(state);

      expect(wallet.debit(brl('25.00'), movement(1)).walletVersion).toBe(8);
      expect(wallet.version).toBe(8);
    });

    it('keeps its own copies of the stored dates', () => {
      const createdAt = new Date(openedAt.getTime());
      const updatedAt = new Date(openedAt.getTime());
      const wallet = Wallet.rehydrate({ ...state, createdAt, updatedAt });

      createdAt.setUTCFullYear(2000);
      updatedAt.setUTCFullYear(2000);

      expect(wallet.createdAt).toEqual(openedAt);
      expect(wallet.updatedAt).toEqual(openedAt);
    });
  });

  describe('debit', () => {
    it('subtracts the amount and returns the matching debit entry', () => {
      const wallet = openWallet();

      const entry = wallet.debit(brl('80.00'), movement(1));

      expect(wallet.balance.equals(brl('20.00'))).toBe(true);
      expect(entry.id).toBe('ledger-entry-1');
      expect(entry.walletId).toBe('wallet-1');
      expect(entry.transactionId).toBe('transaction-1');
      expect(entry.direction).toBe(LedgerDirection.Debit);
      expect(entry.money.equals(brl('80.00'))).toBe(true);
      expect(entry.balanceBefore.equals(brl('100.00'))).toBe(true);
      expect(entry.balanceAfter.equals(brl('20.00'))).toBe(true);
      expect(entry.createdAt).toEqual(movement(1).occurredAt);
      expect(entry.isBalanced()).toBe(true);
    });

    it('bumps the version and records it on the entry', () => {
      const wallet = openWallet();

      const entry = wallet.debit(brl('10.00'), movement(1));

      expect(wallet.version).toBe(2);
      expect(entry.walletVersion).toBe(2);
    });

    it('updates the last change date to when the movement happened', () => {
      const wallet = openWallet();

      wallet.debit(brl('10.00'), movement(1));

      expect(wallet.updatedAt).toEqual(movement(1).occurredAt);
      expect(wallet.createdAt).toEqual(openedAt);
    });

    it('allows a debit that takes the balance exactly to zero', () => {
      const wallet = openWallet();

      wallet.debit(brl('100.00'), movement(1));

      expect(wallet.balance.isZero()).toBe(true);
    });

    it('rejects a debit larger than the balance', () => {
      const wallet = openWallet();

      const error = captureError(() =>
        wallet.debit(brl('100.01'), movement(1)),
      );

      expect(error).toBeInstanceOf(InsufficientFundsError);

      const insufficientFunds = error as InsufficientFundsError;

      expect(insufficientFunds.walletId).toBe('wallet-1');
      expect(insufficientFunds.balance.equals(brl('100.00'))).toBe(true);
      expect(insufficientFunds.requestedAmount.equals(brl('100.01'))).toBe(
        true,
      );
    });

    it('rejects any debit from an empty wallet', () => {
      const wallet = openWallet(brl('0.00'));

      expect(() => wallet.debit(brl('0.01'), movement(1))).toThrow(
        InsufficientFundsError,
      );
    });

    it('rejects a debit in another currency', () => {
      const wallet = openWallet();

      expect(() => wallet.debit(usd('10.00'), movement(1))).toThrow(
        CurrencyMismatchError,
      );
    });

    it.each([
      ['zero', brl('0.00')],
      ['negative', brl('10.00').negate()],
    ])('rejects a %s amount', (_description, money) => {
      const wallet = openWallet();

      expect(() => wallet.debit(money, movement(1))).toThrow(
        NonPositiveAmountError,
      );
    });

    it.each([
      ['insufficient funds', brl('500.00')],
      ['another currency', usd('10.00')],
      ['a zero amount', brl('0.00')],
    ])(
      'keeps balance, version and last change date when rejected for %s',
      (_description, money) => {
        const wallet = openWallet();

        expect(() => wallet.debit(money, movement(1))).toThrow();

        expect(wallet.balance.equals(brl('100.00'))).toBe(true);
        expect(wallet.version).toBe(1);
        expect(wallet.updatedAt).toEqual(openedAt);
      },
    );
  });

  describe('credit', () => {
    it('adds the amount and returns the matching credit entry', () => {
      const wallet = openWallet();

      const entry = wallet.credit(brl('25.50'), movement(1));

      expect(wallet.balance.equals(brl('125.50'))).toBe(true);
      expect(entry.id).toBe('ledger-entry-1');
      expect(entry.walletId).toBe('wallet-1');
      expect(entry.transactionId).toBe('transaction-1');
      expect(entry.direction).toBe(LedgerDirection.Credit);
      expect(entry.money.equals(brl('25.50'))).toBe(true);
      expect(entry.balanceBefore.equals(brl('100.00'))).toBe(true);
      expect(entry.balanceAfter.equals(brl('125.50'))).toBe(true);
      expect(entry.createdAt).toEqual(movement(1).occurredAt);
      expect(entry.isBalanced()).toBe(true);
    });

    it('bumps the version and records it on the entry', () => {
      const wallet = openWallet();

      const entry = wallet.credit(brl('1.00'), movement(1));

      expect(wallet.version).toBe(2);
      expect(entry.walletVersion).toBe(2);
    });

    it('updates the last change date to when the movement happened', () => {
      const wallet = openWallet();

      wallet.credit(brl('1.00'), movement(1));

      expect(wallet.updatedAt).toEqual(movement(1).occurredAt);
    });

    it('credits a wallet opened with zero balance', () => {
      const wallet = openWallet(brl('0.00'));

      wallet.credit(brl('0.01'), movement(1));

      expect(wallet.balance.equals(brl('0.01'))).toBe(true);
    });

    it('rejects a credit that would take the balance above the largest storable amount', () => {
      const wallet = openWallet(brl('999999999999999999.99'));

      expect(() => wallet.credit(brl('0.01'), movement(1))).toThrow(
        MoneyAmountOutOfRangeError,
      );
      expect(wallet.balance.equals(brl('999999999999999999.99'))).toBe(true);
      expect(wallet.version).toBe(1);
      expect(wallet.updatedAt).toEqual(openedAt);
    });

    it('rejects a credit in another currency', () => {
      const wallet = openWallet();

      expect(() => wallet.credit(usd('10.00'), movement(1))).toThrow(
        CurrencyMismatchError,
      );
    });

    it.each([
      ['zero', brl('0.00')],
      ['negative', brl('10.00').negate()],
    ])('rejects a %s amount', (_description, money) => {
      const wallet = openWallet();

      expect(() => wallet.credit(money, movement(1))).toThrow(
        NonPositiveAmountError,
      );
    });

    it.each([
      ['another currency', usd('10.00')],
      ['a zero amount', brl('0.00')],
    ])(
      'keeps balance, version and last change date when rejected for %s',
      (_description, money) => {
        const wallet = openWallet();

        expect(() => wallet.credit(money, movement(1))).toThrow();

        expect(wallet.balance.equals(brl('100.00'))).toBe(true);
        expect(wallet.version).toBe(1);
        expect(wallet.updatedAt).toEqual(openedAt);
      },
    );
  });

  describe('isOwnedBy', () => {
    it('confirms the player who owns the wallet', () => {
      expect(openWallet().isOwnedBy('player-1')).toBe(true);
    });

    it('denies any other player', () => {
      expect(openWallet().isOwnedBy('player-2')).toBe(false);
    });
  });

  describe('getters', () => {
    it('returns a copy of the last change date that cannot change the wallet', () => {
      const wallet = openWallet();

      wallet.updatedAt.setUTCFullYear(2000);

      expect(wallet.updatedAt).toEqual(openedAt);
    });
  });

  describe('balance and ledger consistency', () => {
    it('accepts the first of two bets of 80.00 on 100.00 and rejects the second', () => {
      const wallet = openWallet(brl('100.00'));

      const firstBet = wallet.debit(brl('80.00'), movement(1));
      const secondBet = captureError(() =>
        wallet.debit(brl('80.00'), movement(2)),
      );

      expect(firstBet.balanceAfter.equals(brl('20.00'))).toBe(true);
      expect(secondBet).toBeInstanceOf(InsufficientFundsError);
      expect(wallet.balance.equals(brl('20.00'))).toBe(true);
      expect(wallet.version).toBe(2);
    });

    it('chains every entry so the balance always matches the ledger', () => {
      const { wallet, openingEntry } = Wallet.open(openProps());
      const entries = [
        openingEntry,
        wallet.debit(brl('25.00'), movement(1)),
        wallet.credit(brl('50.00'), movement(2)),
        wallet.debit(brl('125.00'), movement(3)),
        wallet.credit(brl('0.01'), movement(4)),
      ].filter((entry) => entry !== undefined);

      entries.forEach((entry, index) => {
        expect(entry.isBalanced()).toBe(true);
        expect(entry.walletVersion).toBe(index + 1);

        const previousEntry = entries[index - 1];

        if (previousEntry) {
          expect(entry.balanceBefore.equals(previousEntry.balanceAfter)).toBe(
            true,
          );
        }
      });
      const ledgerTotal = entries.reduce(
        (total, entry) =>
          entry.direction === LedgerDirection.Credit
            ? total.add(entry.money)
            : total.subtract(entry.money),
        Money.zero('BRL'),
      );

      expect(ledgerTotal.equals(wallet.balance)).toBe(true);
      expect(wallet.balance.equals(brl('0.01'))).toBe(true);
      expect(wallet.version).toBe(5);
    });
  });
});
