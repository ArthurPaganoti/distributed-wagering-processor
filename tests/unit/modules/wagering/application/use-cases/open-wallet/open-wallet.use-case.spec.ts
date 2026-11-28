import { beforeEach, describe, expect, it } from 'bun:test';
import { hashWagerTransactionPayload } from '../../../../../../../src/modules/wagering/application/hash-wager-transaction-payload.js';
import { OpenWalletUseCase } from '../../../../../../../src/modules/wagering/application/use-cases/open-wallet/open-wallet.use-case.js';
import {
  describeOpeningPayload,
  internalProviderId,
} from '../../../../../../../src/modules/wagering/domain/entities/wager-transaction.js';
import { WagerTransactionKind } from '../../../../../../../src/modules/wagering/domain/value-objects/wager-transaction-kind.js';
import { WagerTransactionStatus } from '../../../../../../../src/modules/wagering/domain/value-objects/wager-transaction-status.js';
import { WalletAlreadyExistsError } from '../../../../../../../src/modules/wallet/application/errors/wallet-already-exists.error.js';
import { NegativeInitialBalanceError } from '../../../../../../../src/modules/wallet/domain/errors/negative-initial-balance.error.js';
import { LedgerDirection } from '../../../../../../../src/modules/wallet/domain/value-objects/ledger-direction.js';
import { Money } from '../../../../../../../src/shared/domain/money/money.js';
import {
  FixedClock,
  InMemoryWageringStore,
  InMemoryWageringUnitOfWork,
  SequentialIdentifierGenerator,
} from '../../../../../../support/in-memory-wagering.js';
import { rejectionOf } from '../../../../../../support/rejection.js';

function brl(amount: string): Money {
  return Money.from({ amount, currency: 'BRL' });
}

const openedAt = new Date('2026-11-28T09:00:00.000Z');

let store: InMemoryWageringStore;
let unitOfWork: InMemoryWageringUnitOfWork;
let useCase: OpenWalletUseCase;

function open(initialBalance: Money, playerId = 'player-1') {
  return useCase.execute({
    playerId,
    initialBalance,
    correlationId: 'correlation-1',
  });
}

beforeEach(() => {
  store = new InMemoryWageringStore();
  unitOfWork = new InMemoryWageringUnitOfWork(store);
  useCase = new OpenWalletUseCase(
    unitOfWork,
    new FixedClock(openedAt),
    new SequentialIdentifierGenerator('generated'),
  );
});

describe('OpenWalletUseCase', () => {
  describe('with an initial balance', () => {
    it('opens the wallet at version 1 with the balance', async () => {
      const wallet = await open(brl('1000.00'));

      expect(wallet.id).toBe('generated-1');
      expect(wallet.playerId).toBe('player-1');
      expect(wallet.balance.equals(brl('1000.00'))).toBe(true);
      expect(wallet.version).toBe(1);
      expect(wallet.createdAt).toEqual(openedAt);
      expect(store.wallet(wallet.id)?.balance.equals(brl('1000.00'))).toBe(
        true,
      );
    });

    it('records the internal opening transaction as processed', async () => {
      const wallet = await open(brl('1000.00'));

      const [opening] = store.transactions();

      expect(store.transactions()).toHaveLength(1);
      expect(opening?.id).toBe('generated-2');
      expect(opening?.kind).toBe(WagerTransactionKind.Opening);
      expect(opening?.providerId).toBe(internalProviderId);
      expect(opening?.walletId).toBe(wallet.id);
      expect(opening?.status).toBe(WagerTransactionStatus.Processed);
      expect(opening?.observedBalance?.equals(brl('1000.00'))).toBe(true);
      expect(opening?.processedAt).toEqual(openedAt);
      expect(opening?.payloadHash).toBe(
        hashWagerTransactionPayload(
          describeOpeningPayload({
            walletId: wallet.id,
            playerId: 'player-1',
            money: brl('1000.00'),
          }),
        ),
      );
    });

    it('records the opening credit in the ledger', async () => {
      const wallet = await open(brl('1000.00'));

      expect(store.ledgerEntries).toHaveLength(1);

      const [entry] = store.ledgerEntries;

      expect(entry?.id).toBe('generated-3');
      expect(entry?.walletId).toBe(wallet.id);
      expect(entry?.transactionId).toBe('generated-2');
      expect(entry?.direction).toBe(LedgerDirection.Credit);
      expect(entry?.balanceBefore.equals(brl('0.00'))).toBe(true);
      expect(entry?.balanceAfter.equals(brl('1000.00'))).toBe(true);
      expect(entry?.walletVersion).toBe(1);
    });

    it('publishes the processed opening and the balance change', async () => {
      const wallet = await open(brl('1000.00'));

      expect(
        store.outboxMessages.map((message) => [
          message.eventType,
          message.aggregateId,
        ]),
      ).toEqual([
        ['WagerTransactionProcessed', 'generated-2'],
        ['WalletBalanceChanged', wallet.id],
      ]);

      for (const message of store.outboxMessages) {
        expect(message.payload['correlationId']).toBe('correlation-1');
        expect(message.occurredAt).toEqual(openedAt);
      }
    });
  });

  describe('with a zero balance', () => {
    it('opens only the wallet, without transaction, ledger or event', async () => {
      const wallet = await open(brl('0.00'));

      expect(wallet.balance.isZero()).toBe(true);
      expect(store.wallet(wallet.id)).toBeDefined();
      expect(store.transactions()).toHaveLength(0);
      expect(store.ledgerEntries).toHaveLength(0);
      expect(store.outboxMessages).toHaveLength(0);
    });
  });

  describe('what is refused', () => {
    it('refuses a second wallet for the same player and currency and keeps nothing new', async () => {
      await open(brl('1000.00'));

      const error = await rejectionOf(open(brl('50.00')));

      expect(error).toBeInstanceOf(WalletAlreadyExistsError);
      expect(store.transactions()).toHaveLength(1);
      expect(store.ledgerEntries).toHaveLength(1);
      expect(store.outboxMessages).toHaveLength(2);
    });

    it('opens a wallet in another currency for the same player', async () => {
      await open(brl('1000.00'));

      const wallet = await open(
        Money.from({ amount: '5.00', currency: 'USD' }),
      );

      expect(wallet.currency).toBe('USD');
    });

    it('refuses a negative initial balance before touching the database', async () => {
      const error = await rejectionOf(open(brl('1.00').negate()));

      expect(error).toBeInstanceOf(NegativeInitialBalanceError);
      expect(unitOfWork.runs).toBe(0);
    });
  });
});
