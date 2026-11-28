import { beforeEach, describe, expect, it } from 'bun:test';
import { WagerTransactionProcessor } from '../../../../../../src/modules/wagering/application/services/wager-transaction-processor.js';
import {
  type CreateWagerTransactionProps,
  WagerTransaction,
} from '../../../../../../src/modules/wagering/domain/entities/wager-transaction.js';
import { RejectionCode } from '../../../../../../src/modules/wagering/domain/value-objects/failure-code.js';
import {
  WagerTransactionKind,
  type WagerTransactionKind as Kind,
} from '../../../../../../src/modules/wagering/domain/value-objects/wager-transaction-kind.js';
import { WagerTransactionStatus } from '../../../../../../src/modules/wagering/domain/value-objects/wager-transaction-status.js';
import { Wallet } from '../../../../../../src/modules/wallet/domain/entities/wallet.js';
import { LedgerDirection } from '../../../../../../src/modules/wallet/domain/value-objects/ledger-direction.js';
import { MoneyAmountOutOfRangeError } from '../../../../../../src/shared/domain/money/errors/money-amount-out-of-range.error.js';
import { Money } from '../../../../../../src/shared/domain/money/money.js';
import {
  FixedClock,
  InMemoryWageringStore,
  InMemoryWageringUnitOfWork,
  SequentialIdentifierGenerator,
} from '../../../../../support/in-memory-wagering.js';
import { rejectionOf } from '../../../../../support/rejection.js';

function brl(amount: string): Money {
  return Money.from({ amount, currency: 'BRL' });
}

const createdAt = new Date('2026-11-28T10:00:00.000Z');
const processedAt = new Date('2026-11-28T10:00:05.000Z');
const context = { correlationId: 'correlation-1', causationId: 'message-1' };

let store: InMemoryWageringStore;
let unitOfWork: InMemoryWageringUnitOfWork;
let processor: WagerTransactionProcessor;
let transactionCounter: number;

function seedWallet(balance: string, playerId = 'player-1'): void {
  store.saveWallet(
    Wallet.rehydrate({
      id: 'wallet-1',
      playerId,
      currency: 'BRL',
      balance: brl(balance),
      version: 3,
      createdAt,
      updatedAt: createdAt,
    }),
  );
}

function transactionProps(
  kind: Kind,
  overrides: Partial<CreateWagerTransactionProps> = {},
): CreateWagerTransactionProps {
  transactionCounter += 1;

  const externalTransactionId = `external-${String(transactionCounter)}`;

  return {
    id: `transaction-${String(transactionCounter)}`,
    providerId: 'provider-a',
    externalTransactionId,
    idempotencyKey: `provider-a:${externalTransactionId}`,
    payloadHash: 'payload-hash',
    walletId: 'wallet-1',
    playerId: 'player-1',
    roundId: 'round-1',
    gameId: 'game-1',
    kind,
    money: brl('25.00'),
    referenceExternalTransactionId: undefined,
    createdAt,
    ...overrides,
  };
}

async function submit(
  kind: Kind,
  overrides: Partial<CreateWagerTransactionProps> = {},
): Promise<WagerTransaction> {
  const transaction = WagerTransaction.create(
    transactionProps(kind, overrides),
  );

  store.saveTransaction(transaction);
  await processStored(transaction.id);

  const stored = store.transaction(transaction.id);

  if (stored === undefined) {
    throw new Error('the transaction was not stored');
  }

  return stored;
}

async function processStored(transactionId: string): Promise<void> {
  const transaction = store.transaction(transactionId);
  const wallet = store.wallet('wallet-1');

  if (transaction === undefined || wallet === undefined) {
    throw new Error('missing fixture');
  }

  await processor.process(
    transaction,
    wallet,
    unitOfWork.repositories(),
    context,
  );
}

function balance(): string {
  return store.wallet('wallet-1')?.balance.toString() ?? 'missing';
}

function eventTypes(): string[] {
  return store.outboxMessages.map((message) => message.eventType);
}

beforeEach(() => {
  store = new InMemoryWageringStore();
  unitOfWork = new InMemoryWageringUnitOfWork(store);
  processor = new WagerTransactionProcessor(
    new FixedClock(processedAt),
    new SequentialIdentifierGenerator('generated'),
  );
  transactionCounter = 0;
  seedWallet('100.00');
});

describe('WagerTransactionProcessor', () => {
  describe('a bet', () => {
    it('debits the wallet and records the movement in the ledger', async () => {
      const bet = await submit(WagerTransactionKind.Bet);

      expect(bet.status).toBe(WagerTransactionStatus.Processed);
      expect(bet.observedBalance?.equals(brl('75.00'))).toBe(true);
      expect(bet.processedAt).toEqual(processedAt);
      expect(bet.referenceTransactionId).toBeUndefined();
      expect(balance()).toBe('75.00 BRL');
      expect(store.wallet('wallet-1')?.version).toBe(4);
      expect(store.ledgerEntries).toHaveLength(1);

      const [entry] = store.ledgerEntries;

      expect(entry?.direction).toBe(LedgerDirection.Debit);
      expect(entry?.transactionId).toBe(bet.id);
      expect(entry?.balanceBefore.equals(brl('100.00'))).toBe(true);
      expect(entry?.balanceAfter.equals(brl('75.00'))).toBe(true);
      expect(entry?.walletVersion).toBe(4);
      expect(entry?.createdAt).toEqual(processedAt);
    });

    it('publishes the processed transaction and the balance change', async () => {
      const bet = await submit(WagerTransactionKind.Bet);

      expect(eventTypes()).toEqual([
        'WagerTransactionProcessed',
        'WalletBalanceChanged',
      ]);

      const [processed, balanceChanged] = store.outboxMessages;

      expect(processed?.aggregateId).toBe(bet.id);
      expect(balanceChanged?.aggregateId).toBe('wallet-1');

      for (const message of store.outboxMessages) {
        expect(message.payload['correlationId']).toBe('correlation-1');
        expect(message.payload['causationId']).toBe('message-1');
        expect(message.occurredAt).toEqual(processedAt);
      }

      expect(processed?.id).not.toBe(balanceChanged?.id);
    });

    it('takes the balance exactly to zero', async () => {
      const bet = await submit(WagerTransactionKind.Bet, {
        money: brl('100.00'),
      });

      expect(bet.status).toBe(WagerTransactionStatus.Processed);
      expect(balance()).toBe('0.00 BRL');
    });

    it('is rejected without changing anything when the balance is not enough', async () => {
      const bet = await submit(WagerTransactionKind.Bet, {
        money: brl('100.01'),
      });

      expect(bet.status).toBe(WagerTransactionStatus.Rejected);
      expect(bet.failureCode).toBe(RejectionCode.InsufficientFunds);
      expect(bet.observedBalance?.equals(brl('100.00'))).toBe(true);
      expect(balance()).toBe('100.00 BRL');
      expect(store.wallet('wallet-1')?.version).toBe(3);
      expect(store.ledgerEntries).toHaveLength(0);
      expect(eventTypes()).toEqual(['WagerTransactionRejected']);
    });

    it('omits the causation when the request has none', async () => {
      const transaction = WagerTransaction.create(
        transactionProps(WagerTransactionKind.Bet),
      );

      store.saveTransaction(transaction);

      const wallet = store.wallet('wallet-1');

      if (wallet === undefined) {
        throw new Error('missing wallet');
      }

      await processor.process(transaction, wallet, unitOfWork.repositories(), {
        correlationId: 'correlation-2',
        causationId: undefined,
      });

      for (const message of store.outboxMessages) {
        expect(message.payload['correlationId']).toBe('correlation-2');
        expect(message.payload).not.toHaveProperty('causationId');
      }
    });
  });

  describe('the owner and the currency of the wallet', () => {
    it('rejects a transaction of a player who does not own the wallet', async () => {
      const bet = await submit(WagerTransactionKind.Bet, {
        playerId: 'player-2',
      });

      expect(bet.status).toBe(WagerTransactionStatus.Rejected);
      expect(bet.failureCode).toBe(RejectionCode.WalletOwnerMismatch);
      expect(bet.observedBalance).toBeUndefined();
      expect(store.ledgerEntries).toHaveLength(0);
      expect(eventTypes()).toEqual(['WagerTransactionRejected']);
    });

    it('rejects a transaction in another currency', async () => {
      const bet = await submit(WagerTransactionKind.Bet, {
        money: Money.from({ amount: '25.00', currency: 'USD' }),
      });

      expect(bet.status).toBe(WagerTransactionStatus.Rejected);
      expect(bet.failureCode).toBe(RejectionCode.CurrencyMismatch);
      expect(bet.observedBalance).toBeUndefined();
      expect(balance()).toBe('100.00 BRL');
      expect(store.ledgerEntries).toHaveLength(0);
    });
  });

  describe('a win', () => {
    it('credits the wallet without a reference', async () => {
      const win = await submit(WagerTransactionKind.Win);

      expect(win.status).toBe(WagerTransactionStatus.Processed);
      expect(balance()).toBe('125.00 BRL');
      expect(store.ledgerEntries[0]?.direction).toBe(LedgerDirection.Credit);
    });

    it('credits the wallet and keeps the resolved bet', async () => {
      const bet = await submit(WagerTransactionKind.Bet);

      const win = await submit(WagerTransactionKind.Win, {
        money: brl('60.00'),
        referenceExternalTransactionId: bet.externalTransactionId,
      });

      expect(win.status).toBe(WagerTransactionStatus.Processed);
      expect(win.referenceTransactionId).toBe(bet.id);
      expect(balance()).toBe('135.00 BRL');
    });

    it('is rejected when the credit would go beyond the largest balance', async () => {
      seedWallet('999999999999999999.99');

      const win = WagerTransaction.create(
        transactionProps(WagerTransactionKind.Win, { money: brl('0.01') }),
      );

      store.saveTransaction(win);

      expect(await rejectionOf(processStored(win.id))).toBeInstanceOf(
        MoneyAmountOutOfRangeError,
      );
    });
  });

  describe('a loss', () => {
    it('records the result without moving the balance', async () => {
      const loss = await submit(WagerTransactionKind.Loss, {
        money: brl('0.00'),
      });

      expect(loss.status).toBe(WagerTransactionStatus.Processed);
      expect(loss.observedBalance?.equals(brl('100.00'))).toBe(true);
      expect(balance()).toBe('100.00 BRL');
      expect(store.wallet('wallet-1')?.version).toBe(3);
      expect(store.ledgerEntries).toHaveLength(0);
      expect(eventTypes()).toEqual(['WagerTransactionProcessed']);
    });

    it('keeps the resolved bet', async () => {
      const bet = await submit(WagerTransactionKind.Bet);

      const loss = await submit(WagerTransactionKind.Loss, {
        referenceExternalTransactionId: bet.externalTransactionId,
      });

      expect(loss.referenceTransactionId).toBe(bet.id);
      expect(balance()).toBe('75.00 BRL');
    });
  });

  describe('a refund', () => {
    it('credits back a processed bet', async () => {
      const bet = await submit(WagerTransactionKind.Bet);

      const refund = await submit(WagerTransactionKind.Refund, {
        referenceExternalTransactionId: bet.externalTransactionId,
      });

      expect(refund.status).toBe(WagerTransactionStatus.Processed);
      expect(refund.referenceTransactionId).toBe(bet.id);
      expect(balance()).toBe('100.00 BRL');
      expect(store.ledgerEntries.map((entry) => entry.direction)).toEqual([
        LedgerDirection.Debit,
        LedgerDirection.Credit,
      ]);
    });

    it('is rejected the second time for the same bet', async () => {
      const bet = await submit(WagerTransactionKind.Bet);

      await submit(WagerTransactionKind.Refund, {
        referenceExternalTransactionId: bet.externalTransactionId,
      });

      const secondRefund = await submit(WagerTransactionKind.Refund, {
        referenceExternalTransactionId: bet.externalTransactionId,
      });

      expect(secondRefund.status).toBe(WagerTransactionStatus.Rejected);
      expect(secondRefund.failureCode).toBe(RejectionCode.AlreadyReversed);
      expect(secondRefund.observedBalance?.equals(brl('100.00'))).toBe(true);
      expect(balance()).toBe('100.00 BRL');
      expect(store.ledgerEntries).toHaveLength(2);
    });

    it('is rejected when the amount differs from the bet', async () => {
      const bet = await submit(WagerTransactionKind.Bet);

      const refund = await submit(WagerTransactionKind.Refund, {
        money: brl('20.00'),
        referenceExternalTransactionId: bet.externalTransactionId,
      });

      expect(refund.failureCode).toBe(RejectionCode.AmountMismatch);
    });

    it('is rejected when it points to a win', async () => {
      const win = await submit(WagerTransactionKind.Win);

      const refund = await submit(WagerTransactionKind.Refund, {
        referenceExternalTransactionId: win.externalTransactionId,
      });

      expect(refund.failureCode).toBe(RejectionCode.InvalidReferenceKind);
    });

    it('is rejected when the bet belongs to another round', async () => {
      const bet = await submit(WagerTransactionKind.Bet);

      const refund = await submit(WagerTransactionKind.Refund, {
        roundId: 'round-2',
        referenceExternalTransactionId: bet.externalTransactionId,
      });

      expect(refund.failureCode).toBe(RejectionCode.ReferenceMismatch);
    });

    it('is rejected when it points to itself', async () => {
      const refund = await submit(WagerTransactionKind.Refund, {
        externalTransactionId: 'refund-itself',
        referenceExternalTransactionId: 'refund-itself',
      });

      expect(refund.failureCode).toBe(RejectionCode.ReferenceMismatch);
    });

    it('is rejected when the bet was rejected', async () => {
      const bet = await submit(WagerTransactionKind.Bet, {
        money: brl('500.00'),
      });

      const refund = await submit(WagerTransactionKind.Refund, {
        money: brl('500.00'),
        referenceExternalTransactionId: bet.externalTransactionId,
      });

      expect(refund.failureCode).toBe(RejectionCode.ReferenceNotProcessed);
      expect(balance()).toBe('100.00 BRL');
    });
  });

  describe('a rollback', () => {
    it('credits back a processed bet', async () => {
      const bet = await submit(WagerTransactionKind.Bet);

      const rollback = await submit(WagerTransactionKind.Rollback, {
        referenceExternalTransactionId: bet.externalTransactionId,
      });

      expect(rollback.status).toBe(WagerTransactionStatus.Processed);
      expect(store.ledgerEntries[1]?.direction).toBe(LedgerDirection.Credit);
      expect(balance()).toBe('100.00 BRL');
    });

    it('debits back a processed win', async () => {
      const win = await submit(WagerTransactionKind.Win);

      const rollback = await submit(WagerTransactionKind.Rollback, {
        referenceExternalTransactionId: win.externalTransactionId,
      });

      expect(rollback.status).toBe(WagerTransactionStatus.Processed);
      expect(store.ledgerEntries[1]?.direction).toBe(LedgerDirection.Debit);
      expect(balance()).toBe('100.00 BRL');
    });

    it('debits back a processed refund', async () => {
      const bet = await submit(WagerTransactionKind.Bet);
      const refund = await submit(WagerTransactionKind.Refund, {
        referenceExternalTransactionId: bet.externalTransactionId,
      });

      const rollback = await submit(WagerTransactionKind.Rollback, {
        referenceExternalTransactionId: refund.externalTransactionId,
      });

      expect(rollback.status).toBe(WagerTransactionStatus.Processed);
      expect(rollback.referenceTransactionId).toBe(refund.id);
      expect(balance()).toBe('75.00 BRL');
    });

    it('is rejected for a bet that was already refunded', async () => {
      const bet = await submit(WagerTransactionKind.Bet);

      await submit(WagerTransactionKind.Refund, {
        referenceExternalTransactionId: bet.externalTransactionId,
      });

      const rollback = await submit(WagerTransactionKind.Rollback, {
        referenceExternalTransactionId: bet.externalTransactionId,
      });

      expect(rollback.failureCode).toBe(RejectionCode.AlreadyReversed);
      expect(balance()).toBe('100.00 BRL');
    });

    it('is rejected with its own code when it would overdraw the wallet', async () => {
      const win = await submit(WagerTransactionKind.Win, {
        money: brl('50.00'),
      });

      await submit(WagerTransactionKind.Bet, { money: brl('150.00') });

      const rollback = await submit(WagerTransactionKind.Rollback, {
        money: brl('50.00'),
        referenceExternalTransactionId: win.externalTransactionId,
      });

      expect(rollback.status).toBe(WagerTransactionStatus.Rejected);
      expect(rollback.failureCode).toBe(RejectionCode.ReversalWouldOverdraw);
      expect(rollback.observedBalance?.equals(brl('0.00'))).toBe(true);
      expect(balance()).toBe('0.00 BRL');
    });
  });

  describe('a reference that is not ready', () => {
    it('waits when the reference has not arrived', async () => {
      const refund = await submit(WagerTransactionKind.Refund, {
        referenceExternalTransactionId: 'bet-that-did-not-arrive',
      });

      expect(refund.status).toBe(WagerTransactionStatus.PendingReference);
      expect(refund.failureCode).toBeUndefined();
      expect(refund.observedBalance).toBeUndefined();
      expect(store.ledgerEntries).toHaveLength(0);
      expect(eventTypes()).toEqual(['WagerTransactionPendingReference']);
    });

    it('waits when the reference is still waiting for its own reference', async () => {
      const refund = await submit(WagerTransactionKind.Refund, {
        referenceExternalTransactionId: 'bet-that-did-not-arrive',
      });

      const rollback = await submit(WagerTransactionKind.Rollback, {
        referenceExternalTransactionId: refund.externalTransactionId,
      });

      expect(rollback.status).toBe(WagerTransactionStatus.PendingReference);
    });

    it('changes nothing while a waiting transaction still has no reference', async () => {
      const refund = await submit(WagerTransactionKind.Refund, {
        referenceExternalTransactionId: 'bet-that-did-not-arrive',
      });
      const messagesBefore = store.outboxMessages.length;

      await processStored(refund.id);

      expect(store.transaction(refund.id)?.status).toBe(
        WagerTransactionStatus.PendingReference,
      );
      expect(store.outboxMessages).toHaveLength(messagesBefore);
    });

    it('processes a waiting transaction once the reference arrives', async () => {
      const refund = await submit(WagerTransactionKind.Refund, {
        referenceExternalTransactionId: 'late-bet',
      });
      const bet = await submit(WagerTransactionKind.Bet, {
        externalTransactionId: 'late-bet',
      });

      await processStored(refund.id);

      const processedRefund = store.transaction(refund.id);

      expect(processedRefund?.status).toBe(WagerTransactionStatus.Processed);
      expect(processedRefund?.referenceTransactionId).toBe(bet.id);
      expect(balance()).toBe('100.00 BRL');
    });
  });

  describe('waking the transactions that wait for it', () => {
    const scheduledAttempt = new Date('2026-11-28T11:00:00.000Z');

    function scheduleNextAttempt(transactionId: string): void {
      const transactions = store.contents.transactions;
      const state = transactions.get(transactionId);

      if (state === undefined) {
        throw new Error('missing fixture');
      }

      transactions.set(transactionId, {
        ...state,
        nextReferenceAttemptAt: scheduledAttempt,
      });
    }

    it('makes the waiting transactions due once the reference finishes', async () => {
      const refund = await submit(WagerTransactionKind.Refund, {
        referenceExternalTransactionId: 'late-bet',
      });

      scheduleNextAttempt(refund.id);
      await submit(WagerTransactionKind.Bet, {
        externalTransactionId: 'late-bet',
      });

      expect(
        store.transaction(refund.id)?.nextReferenceAttemptAt,
      ).toBeUndefined();
    });

    it('also wakes them when the reference is rejected', async () => {
      const refund = await submit(WagerTransactionKind.Refund, {
        referenceExternalTransactionId: 'late-bet',
      });

      scheduleNextAttempt(refund.id);
      await submit(WagerTransactionKind.Bet, {
        externalTransactionId: 'late-bet',
        money: brl('500.00'),
      });

      expect(
        store.transaction(refund.id)?.nextReferenceAttemptAt,
      ).toBeUndefined();
    });

    it('wakes nobody while the reference itself is still waiting', async () => {
      const rollback = await submit(WagerTransactionKind.Rollback, {
        referenceExternalTransactionId: 'waiting-refund',
      });

      scheduleNextAttempt(rollback.id);
      await submit(WagerTransactionKind.Refund, {
        externalTransactionId: 'waiting-refund',
        referenceExternalTransactionId: 'missing-bet',
      });

      expect(store.transaction(rollback.id)?.nextReferenceAttemptAt).toEqual(
        scheduledAttempt,
      );
    });

    it('leaves alone the transactions of another provider and those waiting for something else', async () => {
      const otherProvider = await submit(WagerTransactionKind.Refund, {
        providerId: 'provider-b',
        referenceExternalTransactionId: 'late-bet',
      });
      const otherReference = await submit(WagerTransactionKind.Refund, {
        referenceExternalTransactionId: 'another-bet',
      });

      scheduleNextAttempt(otherProvider.id);
      scheduleNextAttempt(otherReference.id);
      await submit(WagerTransactionKind.Bet, {
        externalTransactionId: 'late-bet',
      });

      expect(
        store.transaction(otherProvider.id)?.nextReferenceAttemptAt,
      ).toEqual(scheduledAttempt);
      expect(
        store.transaction(otherReference.id)?.nextReferenceAttemptAt,
      ).toEqual(scheduledAttempt);
    });
  });
});
