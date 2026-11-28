import { beforeEach, describe, expect, it } from 'bun:test';
import { ProviderMismatchError } from '../../../../../../src/core/application/errors/provider-mismatch.error.js';
import { MoneyAmountOutOfRangeError } from '../../../../../../src/core/domain/money/errors/money-amount-out-of-range.error.js';
import { Money } from '../../../../../../src/core/domain/money/money.js';
import { ExternalTransactionConflictError } from '../../../../../../src/modules/wagering/application/errors/external-transaction-conflict.error.js';
import { IdempotencyKeyConflictError } from '../../../../../../src/modules/wagering/application/errors/idempotency-key-conflict.error.js';
import { hashWagerTransactionPayload } from '../../../../../../src/modules/wagering/application/hash-wager-transaction-payload.js';
import { WagerTransactionProcessor } from '../../../../../../src/modules/wagering/application/services/wager-transaction-processor.js';
import {
  type SubmitWagerTransactionCommand,
  SubmitWagerTransactionUseCase,
} from '../../../../../../src/modules/wagering/application/use-cases/submit-wager-transaction.use-case.js';
import { InvalidTransactionAmountError } from '../../../../../../src/modules/wagering/domain/errors/invalid-transaction-amount.error.js';
import { KindNotSubmittableError } from '../../../../../../src/modules/wagering/domain/errors/kind-not-submittable.error.js';
import { ReferenceRequiredError } from '../../../../../../src/modules/wagering/domain/errors/reference-required.error.js';
import { RejectionCode } from '../../../../../../src/modules/wagering/domain/failure-code.js';
import { WagerTransactionKind } from '../../../../../../src/modules/wagering/domain/wager-transaction-kind.js';
import { WagerTransactionStatus } from '../../../../../../src/modules/wagering/domain/wager-transaction-status.js';
import { WalletNotFoundError } from '../../../../../../src/modules/wallet/application/errors/wallet-not-found.error.js';
import { Wallet } from '../../../../../../src/modules/wallet/domain/wallet.js';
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

const submittedAt = new Date('2026-11-28T10:00:00.000Z');

let store: InMemoryWageringStore;
let unitOfWork: InMemoryWageringUnitOfWork;
let useCase: SubmitWagerTransactionUseCase;

function command(
  overrides: Partial<SubmitWagerTransactionCommand> = {},
): SubmitWagerTransactionCommand {
  return {
    idempotencyKey: 'provider-a:transaction-1',
    providerId: 'provider-a',
    externalTransactionId: 'transaction-1',
    playerId: 'player-1',
    walletId: 'wallet-1',
    roundId: 'round-1',
    gameId: 'game-1',
    kind: WagerTransactionKind.Bet,
    money: brl('80.00'),
    referenceExternalTransactionId: undefined,
    authenticatedProviderId: undefined,
    correlationId: 'correlation-1',
    causationId: undefined,
    ...overrides,
  };
}

function nothingStored(): void {
  expect(store.transactions()).toHaveLength(0);
  expect(store.ledgerEntries).toHaveLength(0);
  expect(store.outboxMessages).toHaveLength(0);
}

beforeEach(() => {
  store = new InMemoryWageringStore();
  unitOfWork = new InMemoryWageringUnitOfWork(store);

  const clock = new FixedClock(submittedAt);
  const identifiers = new SequentialIdentifierGenerator('generated');

  useCase = new SubmitWagerTransactionUseCase(
    unitOfWork,
    new WagerTransactionProcessor(clock, identifiers),
    clock,
    identifiers,
  );
  store.saveWallet(
    Wallet.rehydrate({
      id: 'wallet-1',
      playerId: 'player-1',
      currency: 'BRL',
      balance: brl('100.00'),
      version: 1,
      createdAt: submittedAt,
      updatedAt: submittedAt,
    }),
  );
});

describe('SubmitWagerTransactionUseCase', () => {
  describe('a new transaction', () => {
    it('applies it and answers with the outcome', async () => {
      const result = await useCase.execute(command());

      expect(result.status).toBe(WagerTransactionStatus.Processed);
      expect(result.balance?.equals(brl('20.00'))).toBe(true);
      expect(result.failureCode).toBeUndefined();
      expect(result.idempotentReplay).toBe(false);
      expect(store.transaction(result.transactionId)).toBeDefined();
    });

    it('stores what the provider sent with the hash of the business fields', async () => {
      const result = await useCase.execute(command());

      const stored = store.transaction(result.transactionId);

      expect(stored?.payloadHash).toBe(hashWagerTransactionPayload(command()));
      expect(stored?.idempotencyKey).toBe('provider-a:transaction-1');
      expect(stored?.createdAt).toEqual(submittedAt);
    });

    it('answers with the rejection code and the balance it saw', async () => {
      const result = await useCase.execute(command({ money: brl('150.00') }));

      expect(result.status).toBe(WagerTransactionStatus.Rejected);
      expect(result.failureCode).toBe(RejectionCode.InsufficientFunds);
      expect(result.balance?.equals(brl('100.00'))).toBe(true);
    });

    it('answers without a balance while the reference has not arrived', async () => {
      const result = await useCase.execute(
        command({
          kind: WagerTransactionKind.Refund,
          referenceExternalTransactionId: 'missing-bet',
        }),
      );

      expect(result.status).toBe(WagerTransactionStatus.PendingReference);
      expect(result.balance).toBeUndefined();
      expect(result.failureCode).toBeUndefined();
    });

    it('rejects the second of two bets that compete for the same balance', async () => {
      const first = await useCase.execute(command());
      const second = await useCase.execute(
        command({
          idempotencyKey: 'provider-a:transaction-2',
          externalTransactionId: 'transaction-2',
        }),
      );

      expect(first.status).toBe(WagerTransactionStatus.Processed);
      expect(second.status).toBe(WagerTransactionStatus.Rejected);
      expect(second.failureCode).toBe(RejectionCode.InsufficientFunds);
      expect(store.wallet('wallet-1')?.balance.equals(brl('20.00'))).toBe(true);
      expect(store.ledgerEntries).toHaveLength(1);
    });
  });

  describe('the same request again', () => {
    it('answers with the stored outcome and changes nothing', async () => {
      const original = await useCase.execute(command());
      const messagesBefore = store.outboxMessages.length;

      const replay = await useCase.execute(command());

      expect(replay).toEqual({ ...original, idempotentReplay: true });
      expect(store.transactions()).toHaveLength(1);
      expect(store.ledgerEntries).toHaveLength(1);
      expect(store.outboxMessages).toHaveLength(messagesBefore);
      expect(store.wallet('wallet-1')?.balance.equals(brl('20.00'))).toBe(true);
    });

    it('answers with the balance of the original moment, not the current one', async () => {
      const original = await useCase.execute(command());

      await useCase.execute(
        command({
          idempotencyKey: 'provider-a:transaction-2',
          externalTransactionId: 'transaction-2',
          kind: WagerTransactionKind.Win,
          money: brl('30.00'),
        }),
      );

      const replay = await useCase.execute(command());

      expect(replay.balance?.equals(brl('20.00'))).toBe(true);
      expect(replay.transactionId).toBe(original.transactionId);
    });

    it('answers with the stored rejection', async () => {
      await useCase.execute(command({ money: brl('150.00') }));

      const replay = await useCase.execute(command({ money: brl('150.00') }));

      expect(replay.status).toBe(WagerTransactionStatus.Rejected);
      expect(replay.failureCode).toBe(RejectionCode.InsufficientFunds);
      expect(replay.idempotentReplay).toBe(true);
    });

    it('ignores the transport fields that are not part of the payload', async () => {
      await useCase.execute(command());

      const replay = await useCase.execute(
        command({ correlationId: 'correlation-2', causationId: 'message-9' }),
      );

      expect(replay.idempotentReplay).toBe(true);
    });
  });

  describe('a conflict', () => {
    it('refuses the same key with a different payload', async () => {
      await useCase.execute(command());

      const error = await rejectionOf(
        useCase.execute(command({ money: brl('10.00') })),
      );

      expect(error).toBeInstanceOf(IdempotencyKeyConflictError);
      expect(store.transactions()).toHaveLength(1);
      expect(store.ledgerEntries).toHaveLength(1);
    });

    it('refuses the same key with a payload that points to a wallet that does not exist', async () => {
      await useCase.execute(command());

      const error = await rejectionOf(
        useCase.execute(command({ walletId: 'wallet-that-does-not-exist' })),
      );

      expect(error).toBeInstanceOf(IdempotencyKeyConflictError);
    });

    it('refuses the same external transaction under another key and keeps nothing', async () => {
      await useCase.execute(command());

      const messagesBefore = store.outboxMessages.length;

      const error = await rejectionOf(
        useCase.execute(command({ idempotencyKey: 'another-key' })),
      );

      expect(error).toBeInstanceOf(ExternalTransactionConflictError);
      expect(store.transactions()).toHaveLength(1);
      expect(store.outboxMessages).toHaveLength(messagesBefore);
    });
  });

  describe('a request that never becomes a transaction', () => {
    it('refuses a provider other than the authenticated one', async () => {
      const error = await rejectionOf(
        useCase.execute(command({ authenticatedProviderId: 'provider-b' })),
      );

      expect(error).toBeInstanceOf(ProviderMismatchError);
      expect(unitOfWork.runs).toBe(0);
    });

    it('accepts the provider that is authenticated', async () => {
      const result = await useCase.execute(
        command({ authenticatedProviderId: 'provider-a' }),
      );

      expect(result.status).toBe(WagerTransactionStatus.Processed);
    });

    it.each([
      [
        'an opening',
        { kind: WagerTransactionKind.Opening },
        KindNotSubmittableError,
      ],
      ['a zero bet', { money: brl('0.00') }, InvalidTransactionAmountError],
      [
        'a refund without a reference',
        { kind: WagerTransactionKind.Refund },
        ReferenceRequiredError,
      ],
    ])(
      'refuses %s before touching the database',
      async (_case, overrides, errorType) => {
        const error = await rejectionOf(useCase.execute(command(overrides)));

        expect(error).toBeInstanceOf(errorType);
        expect(unitOfWork.runs).toBe(0);
      },
    );

    it('refuses a wallet that does not exist and keeps nothing', async () => {
      const error = await rejectionOf(
        useCase.execute(command({ walletId: 'wallet-that-does-not-exist' })),
      );

      expect(error).toBeInstanceOf(WalletNotFoundError);
      nothingStored();
    });

    it('keeps nothing when processing fails unexpectedly', async () => {
      store.saveWallet(
        Wallet.rehydrate({
          id: 'wallet-1',
          playerId: 'player-1',
          currency: 'BRL',
          balance: brl('999999999999999999.99'),
          version: 1,
          createdAt: submittedAt,
          updatedAt: submittedAt,
        }),
      );

      const error = await rejectionOf(
        useCase.execute(
          command({ kind: WagerTransactionKind.Win, money: brl('0.01') }),
        ),
      );

      expect(error).toBeInstanceOf(MoneyAmountOutOfRangeError);
      nothingStored();
    });
  });
});
