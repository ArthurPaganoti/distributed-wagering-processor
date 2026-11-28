import { describe, expect, it } from 'bun:test';
import {
  inboxMessageFromRow,
  inboxMessageToRow,
} from '../../../../../infrastructure/database/mappers/inbox-message.mapper.js';
import { outboxMessageToRow } from '../../../../../infrastructure/database/mappers/outbox-message.mapper.js';
import {
  wagerTransactionFromRow,
  wagerTransactionOutcomeToRow,
  wagerTransactionToRow,
  type WagerTransactionRow,
} from '../../../../../infrastructure/database/mappers/wager-transaction.mapper.js';
import {
  walletLedgerEntryFromRow,
  walletLedgerEntryToRow,
} from '../../../../../infrastructure/database/mappers/wallet-ledger-entry.mapper.js';
import {
  walletFromRow,
  walletToRow,
} from '../../../../../infrastructure/database/mappers/wallet.mapper.js';
import { IntegrationEvent } from '../../../../../src/integration/contracts/integration-event.js';
import { InboxMessage } from '../../../../../src/integration/domain/inbox/inbox-message.js';
import { OutboxMessage } from '../../../../../src/integration/domain/outbox/outbox-message.js';
import { WagerTransaction } from '../../../../../src/modules/wagering/domain/entities/wager-transaction.js';
import { RejectionCode } from '../../../../../src/modules/wagering/domain/value-objects/failure-code.js';
import { WagerTransactionStatus } from '../../../../../src/modules/wagering/domain/value-objects/wager-transaction-status.js';
import { WalletLedgerEntry } from '../../../../../src/modules/wallet/domain/entities/wallet-ledger-entry.js';
import { Wallet } from '../../../../../src/modules/wallet/domain/entities/wallet.js';
import { LedgerDirection } from '../../../../../src/modules/wallet/domain/value-objects/ledger-direction.js';
import { Money } from '../../../../../src/shared/domain/money/money.js';

function brl(amount: string): Money {
  return Money.from({ amount, currency: 'BRL' });
}

const createdAt = new Date('2026-11-28T10:00:00.000Z');
const updatedAt = new Date('2026-11-28T10:05:00.000Z');
const processedAt = new Date('2026-11-28T10:00:01.000Z');

describe('wallet mapper', () => {
  const row = {
    id: 'wallet-1',
    playerId: 'player-1',
    currency: 'BRL',
    balance: '975.00',
    version: 3,
    createdAt,
    updatedAt,
  };

  it('rebuilds the wallet with an exact balance', () => {
    const wallet = walletFromRow(row);

    expect(wallet.id).toBe('wallet-1');
    expect(wallet.playerId).toBe('player-1');
    expect(wallet.currency).toBe('BRL');
    expect(wallet.balance.equals(brl('975.00'))).toBe(true);
    expect(wallet.version).toBe(3);
    expect(wallet.createdAt).toEqual(createdAt);
    expect(wallet.updatedAt).toEqual(updatedAt);
  });

  it('writes the balance as a decimal string with two places', () => {
    const wallet = Wallet.rehydrate({
      ...row,
      balance: brl('975'),
    });

    expect(walletToRow(wallet)).toEqual(row);
  });
});

describe('wallet ledger entry mapper', () => {
  it('writes every field with exact amounts', () => {
    const entry = WalletLedgerEntry.create({
      id: 'entry-1',
      walletId: 'wallet-1',
      transactionId: 'transaction-1',
      direction: LedgerDirection.Debit,
      money: brl('25'),
      balanceBefore: brl('1000.00'),
      balanceAfter: brl('975.00'),
      walletVersion: 2,
      createdAt,
    });

    expect(walletLedgerEntryToRow(entry)).toEqual({
      id: 'entry-1',
      walletId: 'wallet-1',
      transactionId: 'transaction-1',
      direction: 'DEBIT',
      amount: '25.00',
      currency: 'BRL',
      balanceBefore: '1000.00',
      balanceAfter: '975.00',
      walletVersion: 2,
      createdAt,
    });
  });
});

describe('wallet ledger entry mapper when reading', () => {
  it('rebuilds the entry with exact amounts in the currency of the row', () => {
    const entry = walletLedgerEntryFromRow({
      id: 'entry-1',
      walletId: 'wallet-1',
      transactionId: 'transaction-1',
      direction: 'CREDIT',
      amount: '0.10',
      currency: 'USD',
      balanceBefore: '999999999999999999.89',
      balanceAfter: '999999999999999999.99',
      walletVersion: 7,
      createdAt,
    });

    expect(entry.id).toBe('entry-1');
    expect(entry.walletId).toBe('wallet-1');
    expect(entry.transactionId).toBe('transaction-1');
    expect(entry.direction).toBe(LedgerDirection.Credit);
    expect(entry.money.toJSON()).toEqual({ amount: '0.10', currency: 'USD' });
    expect(entry.balanceBefore.toJSON().amount).toBe('999999999999999999.89');
    expect(entry.balanceAfter.toJSON().amount).toBe('999999999999999999.99');
    expect(entry.walletVersion).toBe(7);
    expect(entry.createdAt).toEqual(createdAt);
    expect(entry.isBalanced()).toBe(true);
  });

  it('writes back the same row it read', () => {
    const row = {
      id: 'entry-1',
      walletId: 'wallet-1',
      transactionId: 'transaction-1',
      direction: 'DEBIT',
      amount: '25.00',
      currency: 'BRL',
      balanceBefore: '100.00',
      balanceAfter: '75.00',
      walletVersion: 2,
      createdAt,
    };

    expect(walletLedgerEntryToRow(walletLedgerEntryFromRow(row))).toEqual(row);
  });
});

describe('wager transaction mapper', () => {
  const pendingRow: WagerTransactionRow = {
    id: 'transaction-1',
    providerId: 'provider-a',
    externalTransactionId: 'external-1',
    idempotencyKey: 'provider-a:external-1',
    payloadHash: 'a'.repeat(64),
    walletId: 'wallet-1',
    playerId: 'player-1',
    roundId: 'round-1',
    gameId: 'game-1',
    kind: 'BET',
    amount: '25.00',
    currency: 'BRL',
    referenceExternalTransactionId: null,
    referenceTransactionId: null,
    status: 'PENDING',
    failureCode: null,
    observedBalance: null,
    processedAt: null,
    referenceAttempts: 0,
    nextReferenceAttemptAt: null,
    createdAt,
  };

  it('writes a new transaction with empty outcome columns', () => {
    const transaction = WagerTransaction.create({
      id: 'transaction-1',
      providerId: 'provider-a',
      externalTransactionId: 'external-1',
      idempotencyKey: 'provider-a:external-1',
      payloadHash: 'a'.repeat(64),
      walletId: 'wallet-1',
      playerId: 'player-1',
      roundId: 'round-1',
      gameId: 'game-1',
      kind: 'BET',
      money: brl('25'),
      referenceExternalTransactionId: undefined,
      createdAt,
    });

    expect(wagerTransactionToRow(transaction)).toEqual(pendingRow);
  });

  it('rebuilds a pending transaction without outcome', () => {
    const transaction = wagerTransactionFromRow(pendingRow);

    expect(transaction.status).toBe(WagerTransactionStatus.Pending);
    expect(transaction.money.equals(brl('25.00'))).toBe(true);
    expect(transaction.referenceExternalTransactionId).toBeUndefined();
    expect(transaction.referenceTransactionId).toBeUndefined();
    expect(transaction.failureCode).toBeUndefined();
    expect(transaction.observedBalance).toBeUndefined();
    expect(transaction.processedAt).toBeUndefined();
    expect(wagerTransactionToRow(transaction)).toEqual(pendingRow);
  });

  it('rebuilds a processed reversal with its outcome', () => {
    const row: WagerTransactionRow = {
      ...pendingRow,
      kind: 'REFUND',
      referenceExternalTransactionId: 'bet-1',
      referenceTransactionId: 'transaction-0',
      status: 'PROCESSED',
      observedBalance: '1000.00',
      processedAt,
    };

    const transaction = wagerTransactionFromRow(row);

    expect(transaction.referenceExternalTransactionId).toBe('bet-1');
    expect(transaction.referenceTransactionId).toBe('transaction-0');
    expect(transaction.observedBalance?.equals(brl('1000.00'))).toBe(true);
    expect(transaction.processedAt).toEqual(processedAt);
    expect(wagerTransactionToRow(transaction)).toEqual(row);
  });

  it('rebuilds a rejection with its code', () => {
    const row: WagerTransactionRow = {
      ...pendingRow,
      status: 'REJECTED',
      failureCode: RejectionCode.InsufficientFunds,
      observedBalance: '10.00',
    };

    const transaction = wagerTransactionFromRow(row);

    expect(transaction.failureCode).toBe(RejectionCode.InsufficientFunds);
    expect(transaction.observedBalance?.equals(brl('10.00'))).toBe(true);
  });

  it('writes only the outcome columns for an update', () => {
    const transaction = wagerTransactionFromRow(pendingRow);

    transaction.markProcessed({
      referenceTransactionId: undefined,
      observedBalance: brl('975'),
      processedAt,
    });

    expect(wagerTransactionOutcomeToRow(transaction)).toEqual({
      status: 'PROCESSED',
      referenceTransactionId: null,
      failureCode: null,
      observedBalance: '975.00',
      processedAt,
      referenceAttempts: 0,
      nextReferenceAttemptAt: null,
    });
  });
});

class SomethingHappened extends IntegrationEvent<{ readonly value: number }> {
  readonly eventType = 'SomethingHappened';
  readonly version = 1;

  static create(): SomethingHappened {
    return new SomethingHappened({
      eventId: 'event-1',
      aggregateId: 'aggregate-1',
      correlationId: 'correlation-1',
      occurredAt: createdAt,
      data: { value: 1 },
    });
  }
}

describe('outbox message mapper', () => {
  it('writes a pending message with its envelope', () => {
    const message = OutboxMessage.enqueue(SomethingHappened.create());

    expect(outboxMessageToRow(message)).toEqual({
      id: 'event-1',
      aggregateId: 'aggregate-1',
      eventType: 'SomethingHappened',
      payload: message.payload,
      occurredAt: createdAt,
      attempts: 0,
      nextAttemptAt: null,
      publishedAt: null,
    });
  });

  it('writes the retry and publication dates when they exist', () => {
    const message = OutboxMessage.enqueue(SomethingHappened.create());

    message.scheduleRetry(processedAt);
    message.markPublished(updatedAt);

    const row = outboxMessageToRow(message);

    expect(row.attempts).toBe(1);
    expect(row.nextAttemptAt).toEqual(new Date(processedAt.getTime() + 1_000));
    expect(row.publishedAt).toEqual(updatedAt);
  });
});

describe('inbox message mapper', () => {
  it('writes a received message without processing date', () => {
    const message = InboxMessage.receive({
      messageId: 'message-1',
      consumerName: 'consumer-1',
      payloadHash: 'hash-1',
      receivedAt: createdAt,
    });

    expect(inboxMessageToRow(message)).toEqual({
      consumerName: 'consumer-1',
      messageId: 'message-1',
      payloadHash: 'hash-1',
      receivedAt: createdAt,
      processedAt: null,
    });
  });

  it('reads back a processed message', () => {
    const row = {
      consumerName: 'consumer-1',
      messageId: 'message-1',
      payloadHash: 'hash-1',
      receivedAt: createdAt,
      processedAt: processedAt,
    };

    const message = inboxMessageFromRow(row);

    expect(message.isProcessed()).toBe(true);
    expect(message.processedAt).toEqual(processedAt);
    expect(inboxMessageToRow(message)).toEqual(row);
  });

  it('reads back a message that was not processed', () => {
    expect(
      inboxMessageFromRow({
        consumerName: 'consumer-1',
        messageId: 'message-1',
        payloadHash: 'hash-1',
        receivedAt: createdAt,
        processedAt: null,
      }).isProcessed(),
    ).toBe(false);
  });
});
