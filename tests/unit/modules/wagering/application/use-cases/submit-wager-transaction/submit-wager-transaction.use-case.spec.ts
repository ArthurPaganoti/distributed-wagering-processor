import { beforeEach, describe, expect, it } from 'bun:test';
import { ExternalTransactionConflictError } from '../../../../../../../src/modules/wagering/application/errors/external-transaction-conflict.error.js';
import { IdempotencyKeyConflictError } from '../../../../../../../src/modules/wagering/application/errors/idempotency-key-conflict.error.js';
import { hashWagerTransactionPayload } from '../../../../../../../src/modules/wagering/application/hash-wager-transaction-payload.js';
import { WagerTransactionProcessor } from '../../../../../../../src/modules/wagering/application/services/wager-transaction-processor.js';
import {
  type SubmitWagerTransactionCommand,
  SubmitWagerTransactionUseCase,
} from '../../../../../../../src/modules/wagering/application/use-cases/submit-wager-transaction/submit-wager-transaction.use-case.js';
import { InvalidTransactionAmountError } from '../../../../../../../src/modules/wagering/domain/errors/invalid-transaction-amount.error.js';
import { KindNotSubmittableError } from '../../../../../../../src/modules/wagering/domain/errors/kind-not-submittable.error.js';
import { ReferenceRequiredError } from '../../../../../../../src/modules/wagering/domain/errors/reference-required.error.js';
import { RejectionCode } from '../../../../../../../src/modules/wagering/domain/value-objects/failure-code.js';
import { WagerTransactionKind } from '../../../../../../../src/modules/wagering/domain/value-objects/wager-transaction-kind.js';
import { WagerTransactionStatus } from '../../../../../../../src/modules/wagering/domain/value-objects/wager-transaction-status.js';
import { ConcurrentWalletUpdateError } from '../../../../../../../src/modules/wallet/application/errors/concurrent-wallet-update.error.js';
import { WalletNotFoundError } from '../../../../../../../src/modules/wallet/application/errors/wallet-not-found.error.js';
import { Wallet } from '../../../../../../../src/modules/wallet/domain/entities/wallet.js';
import { ProviderMismatchError } from '../../../../../../../src/shared/application/errors/provider-mismatch.error.js';
import {
  TemporarilyUnavailableError,
  TemporaryFailureReason,
} from '../../../../../../../src/shared/application/errors/temporarily-unavailable.error.js';
import {
  DuplicateKind,
  LockConflictCode,
  SubmissionChannel,
} from '../../../../../../../src/shared/application/ports/telemetry.port.js';
import { MoneyAmountOutOfRangeError } from '../../../../../../../src/shared/domain/money/errors/money-amount-out-of-range.error.js';
import { Money } from '../../../../../../../src/shared/domain/money/money.js';
import {
  FixedClock,
  InMemoryWageringStore,
  InMemoryWageringUnitOfWork,
  SequentialIdentifierGenerator,
} from '../../../../../../support/in-memory-wagering.js';
import { RecordingTelemetry } from '../../../../../../support/recording-telemetry.js';
import { rejectionOf } from '../../../../../../support/rejection.js';

function brl(amount: string): Money {
  return Money.from({ amount, currency: 'BRL' });
}

const submittedAt = new Date('2026-11-28T10:00:00.000Z');

let telemetry: RecordingTelemetry;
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
  telemetry = new RecordingTelemetry();

  const clock = new FixedClock(submittedAt);
  const identifiers = new SequentialIdentifierGenerator('generated');

  useCase = new SubmitWagerTransactionUseCase(
    unitOfWork,
    new WagerTransactionProcessor(clock, identifiers),
    clock,
    identifiers,
    telemetry,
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

  describe('telemetry', () => {
    class FailingUnitOfWork extends InMemoryWageringUnitOfWork {
      constructor(private readonly failure: Error) {
        super(new InMemoryWageringStore());
      }

      override run<Result>(): Promise<Result> {
        return Promise.reject(this.failure);
      }
    }

    function useCaseFailingWith(failure: Error): SubmitWagerTransactionUseCase {
      const clock = new FixedClock(submittedAt);
      const identifiers = new SequentialIdentifierGenerator('generated');

      return new SubmitWagerTransactionUseCase(
        new FailingUnitOfWork(failure),
        new WagerTransactionProcessor(clock, identifiers),
        clock,
        identifiers,
        telemetry,
      );
    }

    it('records a first submission over http with its ids, outcome and duration', async () => {
      const result = await useCase.execute(command());

      expect(telemetry.submissions).toEqual([
        {
          transactionId: result.transactionId,
          walletId: 'wallet-1',
          providerId: 'provider-a',
          kind: 'BET',
          status: 'PROCESSED',
          failureCode: undefined,
          channel: SubmissionChannel.Http,
          duplicate: undefined,
          durationMilliseconds: 0,
        },
      ]);
    });

    it('records a business rejection with its failure code', async () => {
      await useCase.execute(command({ money: brl('500.00') }));

      expect(telemetry.submissions[0]).toMatchObject({
        status: 'REJECTED',
        failureCode: 'INSUFFICIENT_FUNDS',
      });
    });

    it('records the same request again as an idempotent replay', async () => {
      await useCase.execute(command());
      await useCase.execute(command());

      expect(telemetry.submissions.map((entry) => entry.duplicate)).toEqual([
        undefined,
        DuplicateKind.IdempotentReplay,
      ]);
    });

    it('records a queue delivery and its redelivery as an inbox redelivery', async () => {
      const delivered = command({
        delivery: {
          consumerName: 'consumer-1',
          messageId: 'message-1',
          payloadHash: 'hash-1',
        },
      });

      await useCase.execute(delivered);
      await useCase.execute(delivered);

      expect(
        telemetry.submissions.map((entry) => [entry.channel, entry.duplicate]),
      ).toEqual([
        [SubmissionChannel.Queue, undefined],
        [SubmissionChannel.Queue, DuplicateKind.InboxRedelivery],
      ]);
    });

    it('measures the time from the submission to the end of its sql transaction', async () => {
      const clock = new FixedClock(submittedAt);
      const identifiers = new SequentialIdentifierGenerator('generated');
      const slowUnitOfWork = new (class extends InMemoryWageringUnitOfWork {
        override async run<Result>(
          work: Parameters<InMemoryWageringUnitOfWork['run']>[0],
        ): Promise<Result> {
          const result = (await super.run(work)) as Result;

          clock.set(new Date(submittedAt.getTime() + 35));

          return result;
        }
      })(store);

      await new SubmitWagerTransactionUseCase(
        slowUnitOfWork,
        new WagerTransactionProcessor(clock, identifiers),
        clock,
        identifiers,
        telemetry,
      ).execute(command());

      expect(telemetry.submissions[0]?.durationMilliseconds).toBe(35);
    });

    const noLockConflict: LockConflictCode[] = [];

    it.each([
      [
        'a concurrent update of the wallet',
        new ConcurrentWalletUpdateError('wallet-1', 1),
        [LockConflictCode.ConcurrentWalletUpdate],
      ],
      [
        'a database lock conflict',
        new TemporarilyUnavailableError(
          'database',
          new Error('deadlock'),
          TemporaryFailureReason.LockConflict,
        ),
        [LockConflictCode.DatabaseLock],
      ],
      [
        'a lost connection',
        new TemporarilyUnavailableError('database', new Error('refused')),
        noLockConflict,
      ],
      ['an unexpected error', new Error('bug'), noLockConflict],
    ])(
      'records %s as a lock conflict only when it is one, and still fails',
      async (_description, failure, lockConflicts) => {
        const error = await rejectionOf(
          useCaseFailingWith(failure).execute(command()),
        );

        expect(error).toBe(failure);
        expect(telemetry.lockConflicts).toEqual(lockConflicts);
        expect(telemetry.submissions).toEqual([]);
      },
    );
  });
});
