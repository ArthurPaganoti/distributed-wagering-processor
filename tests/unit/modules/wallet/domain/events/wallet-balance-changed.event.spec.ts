import { describe, expect, it } from 'bun:test';
import { InvalidEventSourceError } from '../../../../../../src/integration/contracts/errors/invalid-event-source.error.js';
import type { EventContext } from '../../../../../../src/integration/contracts/integration-event.js';
import type { WalletLedgerEntry } from '../../../../../../src/modules/wallet/domain/entities/wallet-ledger-entry.js';
import { Wallet } from '../../../../../../src/modules/wallet/domain/entities/wallet.js';
import { WalletBalanceChanged } from '../../../../../../src/modules/wallet/domain/events/wallet-balance-changed.event.js';
import { Money } from '../../../../../../src/shared/domain/money/money.js';

function brl(amount: string): Money {
  return Money.from({ amount, currency: 'BRL' });
}

const openedAt = new Date('2026-11-28T12:00:00.000Z');

const context: EventContext = {
  eventId: 'event-1',
  correlationId: 'correlation-1',
  causationId: 'transaction-1',
  occurredAt: new Date('2026-11-28T12:00:01.000Z'),
};

function openWallet(id = 'wallet-1'): Wallet {
  return Wallet.open({
    id,
    playerId: 'player-1',
    initialBalance: brl('100.00'),
    openedAt,
    openingMovement: {
      ledgerEntryId: `${id}-opening-entry`,
      transactionId: `${id}-opening`,
    },
  }).wallet;
}

function debit(wallet: Wallet, sequence: number): WalletLedgerEntry {
  return wallet.debit(brl('25.00'), {
    ledgerEntryId: `ledger-entry-${String(sequence)}`,
    transactionId: `transaction-${String(sequence)}`,
    occurredAt: context.occurredAt,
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

describe('WalletBalanceChanged', () => {
  it('describes the balance change of the ledger entry', () => {
    const wallet = openWallet();
    const entry = debit(wallet, 1);

    const event = WalletBalanceChanged.from(wallet, entry, context);

    expect(event.eventType).toBe('WalletBalanceChanged');
    expect(event.version).toBe(1);
    expect(event.aggregateId).toBe('wallet-1');
    expect(event.eventId).toBe('event-1');
    expect(event.correlationId).toBe('correlation-1');
    expect(event.causationId).toBe('transaction-1');
    expect(event.data).toEqual({
      walletId: 'wallet-1',
      transactionId: 'transaction-1',
      direction: 'DEBIT',
      money: { amount: '25.00', currency: 'BRL' },
      balanceBefore: { amount: '100.00', currency: 'BRL' },
      balanceAfter: { amount: '75.00', currency: 'BRL' },
      walletVersion: 2,
    });
  });

  it('describes the opening credit of a wallet', () => {
    const opened = Wallet.open({
      id: 'wallet-1',
      playerId: 'player-1',
      initialBalance: brl('100.00'),
      openedAt,
      openingMovement: {
        ledgerEntryId: 'opening-entry',
        transactionId: 'opening-transaction',
      },
    });
    const openingEntry = opened.openingEntry as WalletLedgerEntry;

    const event = WalletBalanceChanged.from(
      opened.wallet,
      openingEntry,
      context,
    );

    expect(event.data.direction).toBe('CREDIT');
    expect(event.data.balanceBefore).toEqual({
      amount: '0.00',
      currency: 'BRL',
    });
    expect(event.data.walletVersion).toBe(1);
  });

  it('carries money as plain decimal strings, never as money instances', () => {
    const wallet = openWallet();
    const event = WalletBalanceChanged.from(wallet, debit(wallet, 1), context);

    expect(event.data.money).not.toBeInstanceOf(Money);
    expect(JSON.parse(JSON.stringify(event))).toEqual({
      eventId: 'event-1',
      eventType: 'WalletBalanceChanged',
      aggregateId: 'wallet-1',
      correlationId: 'correlation-1',
      causationId: 'transaction-1',
      occurredAt: '2026-11-28T12:00:01.000Z',
      version: 1,
      data: {
        walletId: 'wallet-1',
        transactionId: 'transaction-1',
        direction: 'DEBIT',
        money: { amount: '25.00', currency: 'BRL' },
        balanceBefore: { amount: '100.00', currency: 'BRL' },
        balanceAfter: { amount: '75.00', currency: 'BRL' },
        walletVersion: 2,
      },
    });
  });

  it('refuses a ledger entry of another wallet', () => {
    const otherWallet = openWallet('wallet-2');
    const entry = debit(otherWallet, 1);

    const error = captureError(() =>
      WalletBalanceChanged.from(openWallet(), entry, context),
    );

    expect(error).toBeInstanceOf(InvalidEventSourceError);
    expect((error as InvalidEventSourceError).reason).toBe(
      'the ledger entry ledger-entry-1 belongs to wallet wallet-2, not to wallet wallet-1',
    );
  });

  it('refuses a ledger entry that is not the latest change of the wallet', () => {
    const wallet = openWallet();
    const olderEntry = debit(wallet, 1);

    debit(wallet, 2);

    const error = captureError(() =>
      WalletBalanceChanged.from(wallet, olderEntry, context),
    );

    expect(error).toBeInstanceOf(InvalidEventSourceError);
    expect((error as InvalidEventSourceError).reason).toBe(
      'the ledger entry ledger-entry-1 is version 2, but wallet wallet-1 is at version 3',
    );
  });
});
