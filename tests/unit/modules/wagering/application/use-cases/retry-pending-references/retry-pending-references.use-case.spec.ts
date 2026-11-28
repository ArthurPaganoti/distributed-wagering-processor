import { beforeEach, describe, expect, it } from 'bun:test';
import {
  type ClaimedPendingReference,
  type PendingReferenceClaim,
  PendingReferenceStorePort,
} from '../../../../../../../src/modules/wagering/application/ports/pending-reference-store.port.js';
import type { WageringRepositories } from '../../../../../../../src/modules/wagering/application/ports/wagering-unit-of-work.port.js';
import { WagerTransactionProcessor } from '../../../../../../../src/modules/wagering/application/services/wager-transaction-processor.js';
import {
  type PendingReferenceRetrySettings,
  RetryPendingReferencesUseCase,
} from '../../../../../../../src/modules/wagering/application/use-cases/retry-pending-references/retry-pending-references.use-case.js';
import {
  type CreateWagerTransactionProps,
  WagerTransaction,
} from '../../../../../../../src/modules/wagering/domain/entities/wager-transaction.js';
import { RejectionCode } from '../../../../../../../src/modules/wagering/domain/value-objects/failure-code.js';
import {
  WagerTransactionKind,
  type WagerTransactionKind as Kind,
} from '../../../../../../../src/modules/wagering/domain/value-objects/wager-transaction-kind.js';
import { WagerTransactionStatus } from '../../../../../../../src/modules/wagering/domain/value-objects/wager-transaction-status.js';
import { Wallet } from '../../../../../../../src/modules/wallet/domain/entities/wallet.js';
import { maximumAmount } from '../../../../../../../src/shared/domain/money/money-limits.js';
import { Money } from '../../../../../../../src/shared/domain/money/money.js';
import {
  FixedClock,
  InMemoryWageringStore,
  InMemoryWageringUnitOfWork,
  SequentialIdentifierGenerator,
} from '../../../../../../support/in-memory-wagering.js';
import { RecordingTelemetry } from '../../../../../../support/recording-telemetry.js';

function brl(amount: string): Money {
  return Money.from({ amount, currency: 'BRL' });
}

const createdAt = new Date('2026-11-28T10:00:00.000Z');
const retriedAt = new Date('2026-11-28T10:05:00.000Z');
const submissionOrigin = {
  correlationId: 'correlation-1',
  causationId: 'message-1',
};

const settings: PendingReferenceRetrySettings = {
  batchSize: 5,
  leaseMilliseconds: 30_000,
  policy: {
    maximumAttempts: 3,
    backoff: { initialDelay: 1_000, maximumDelay: 300_000 },
  },
};

class StoredPendingReferences extends PendingReferenceStorePort {
  claims: PendingReferenceClaim[] = [];
  extraClaims: ClaimedPendingReference[] = [];

  constructor(private readonly store: InMemoryWageringStore) {
    super();
  }

  claimDue(claim: PendingReferenceClaim): Promise<ClaimedPendingReference[]> {
    this.claims.push(claim);

    const pending = this.store
      .transactions()
      .filter(
        (transaction) =>
          transaction.status === WagerTransactionStatus.PendingReference,
      )
      .map((transaction) => ({
        transactionId: transaction.id,
        walletId: transaction.walletId,
      }));

    return Promise.resolve(
      [...pending, ...this.extraClaims].slice(0, claim.limit),
    );
  }
}

class UnitOfWorkFailingOn extends InMemoryWageringUnitOfWork {
  constructor(
    store: InMemoryWageringStore,
    private readonly failingRun: number,
  ) {
    super(store);
  }

  override run<Result>(
    work: (repositories: WageringRepositories) => Promise<Result>,
  ): Promise<Result> {
    return super.run(async (repositories) => {
      const result = await work(repositories);

      if (this.runs === this.failingRun) {
        throw new Error('the database went away');
      }

      return result;
    });
  }
}

let store: InMemoryWageringStore;
let unitOfWork: InMemoryWageringUnitOfWork;
let clock: FixedClock;
let processor: WagerTransactionProcessor;
let pendingReferences: StoredPendingReferences;
let transactionCounter: number;
let telemetry: RecordingTelemetry;

function seedWallet(balance: string): void {
  store.saveWallet(
    Wallet.rehydrate({
      id: 'wallet-1',
      playerId: 'player-1',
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
  const wallet = store.wallet('wallet-1');

  if (wallet === undefined) {
    throw new Error('missing wallet');
  }

  store.saveTransaction(transaction);
  await processor.process(
    transaction,
    wallet,
    unitOfWork.repositories(),
    submissionOrigin,
  );

  return stored(transaction.id);
}

function stored(transactionId: string): WagerTransaction {
  const transaction = store.transaction(transactionId);

  if (transaction === undefined) {
    throw new Error('the transaction was not stored');
  }

  return transaction;
}

function useCase(
  chosenUnitOfWork: InMemoryWageringUnitOfWork = unitOfWork,
): RetryPendingReferencesUseCase {
  return new RetryPendingReferencesUseCase(
    pendingReferences,
    chosenUnitOfWork,
    processor,
    clock,
    new SequentialIdentifierGenerator('retry'),
    settings,
    telemetry,
  );
}

function balance(): string {
  return store.wallet('wallet-1')?.balance.amount ?? 'missing';
}

function eventTypesAfter(count: number): string[] {
  return store.outboxMessages.slice(count).map((message) => message.eventType);
}

beforeEach(() => {
  store = new InMemoryWageringStore();
  unitOfWork = new InMemoryWageringUnitOfWork(store);
  clock = new FixedClock(createdAt);
  processor = new WagerTransactionProcessor(
    clock,
    new SequentialIdentifierGenerator('generated'),
  );
  pendingReferences = new StoredPendingReferences(store);
  transactionCounter = 0;
  telemetry = new RecordingTelemetry();
  seedWallet('100.00');
});

describe('RetryPendingReferencesUseCase', () => {
  it('claims the due pending references with a lease and the batch size', async () => {
    clock.set(retriedAt);

    await useCase().execute();

    expect(pendingReferences.claims).toEqual([
      {
        dueAt: retriedAt,
        leaseUntil: new Date('2026-11-28T10:05:30.000Z'),
        limit: 5,
      },
    ]);
  });

  it('does nothing when no pending reference is due', async () => {
    expect(await useCase().execute()).toEqual({
      claimed: 0,
      processed: 0,
      rejected: 0,
      stillWaiting: 0,
      alreadyFinished: 0,
      failed: 0,
      failureReasons: [],
    });
    expect(unitOfWork.runs).toBe(0);
  });

  it('applies a refund once its bet arrives, with the events caused by the refund', async () => {
    const refund = await submit(WagerTransactionKind.Refund, {
      referenceExternalTransactionId: 'late-bet',
    });
    const bet = await submit(WagerTransactionKind.Bet, {
      externalTransactionId: 'late-bet',
    });
    const eventsBefore = store.outboxMessages.length;

    clock.set(retriedAt);

    const result = await useCase().execute();
    const retried = stored(refund.id);

    expect(result).toMatchObject({ claimed: 1, processed: 1, failed: 0 });
    expect(retried.status).toBe(WagerTransactionStatus.Processed);
    expect(retried.referenceTransactionId).toBe(bet.id);
    expect(retried.processedAt).toEqual(retriedAt);
    expect(retried.nextReferenceAttemptAt).toBeUndefined();
    expect(balance()).toBe('100.00');
    expect(eventTypesAfter(eventsBefore)).toEqual([
      'WagerTransactionProcessed',
      'WalletBalanceChanged',
    ]);
    expect(
      store.outboxMessages
        .slice(eventsBefore)
        .map((message) => [
          message.payload['correlationId'],
          message.payload['causationId'],
        ]),
    ).toEqual([
      [refund.id, refund.id],
      [refund.id, refund.id],
    ]);
  });

  it('counts the attempt and schedules the next one while the reference is missing', async () => {
    const refund = await submit(WagerTransactionKind.Refund, {
      referenceExternalTransactionId: 'missing-bet',
    });
    const eventsBefore = store.outboxMessages.length;

    clock.set(retriedAt);

    const result = await useCase().execute();
    const retried = stored(refund.id);

    expect(result).toMatchObject({ claimed: 1, stillWaiting: 1 });
    expect(retried.status).toBe(WagerTransactionStatus.PendingReference);
    expect(retried.referenceAttempts).toBe(1);
    expect(retried.nextReferenceAttemptAt).toEqual(
      new Date('2026-11-28T10:05:01.000Z'),
    );
    expect(eventTypesAfter(eventsBefore)).toEqual([]);
    expect(balance()).toBe('100.00');
  });

  it('rejects with REFERENCE_NOT_FOUND and publishes the rejection once the attempts run out', async () => {
    const refund = await submit(WagerTransactionKind.Refund, {
      referenceExternalTransactionId: 'missing-bet',
    });
    const eventsBefore = store.outboxMessages.length;

    clock.set(retriedAt);

    for (
      let attempt = 0;
      attempt < settings.policy.maximumAttempts;
      attempt += 1
    ) {
      await useCase().execute();
    }

    const retried = stored(refund.id);
    const [rejection] = store.outboxMessages.slice(eventsBefore);

    expect(retried.status).toBe(WagerTransactionStatus.Rejected);
    expect(retried.failureCode).toBe(RejectionCode.ReferenceNotFound);
    expect(retried.observedBalance?.equals(brl('100.00'))).toBe(true);
    expect(retried.referenceAttempts).toBe(settings.policy.maximumAttempts);
    expect(eventTypesAfter(eventsBefore)).toEqual(['WagerTransactionRejected']);

    const rejectionData = rejection?.payload['data'] as
      Record<string, unknown> | undefined;

    expect(rejection?.payload['correlationId']).toBe(refund.id);
    expect(rejectionData?.['failureCode']).toBe(
      RejectionCode.ReferenceNotFound,
    );
    expect(balance()).toBe('100.00');
  });

  it('rejects with REFERENCE_NOT_PROCESSED when the reference exists but never finished', async () => {
    await submit(WagerTransactionKind.Refund, {
      externalTransactionId: 'waiting-refund',
      referenceExternalTransactionId: 'missing-bet',
    });

    const rollback = await submit(WagerTransactionKind.Rollback, {
      referenceExternalTransactionId: 'waiting-refund',
    });

    clock.set(retriedAt);

    for (
      let attempt = 0;
      attempt < settings.policy.maximumAttempts;
      attempt += 1
    ) {
      await useCase().execute();
    }

    expect(stored(rollback.id).failureCode).toBe(
      RejectionCode.ReferenceNotProcessed,
    );
  });

  it('wakes the transactions that wait for one rejected after its attempts', async () => {
    const refund = await submit(WagerTransactionKind.Refund, {
      externalTransactionId: 'waiting-refund',
      referenceExternalTransactionId: 'missing-bet',
    });
    const rollback = await submit(WagerTransactionKind.Rollback, {
      referenceExternalTransactionId: 'waiting-refund',
    });
    const onlyTheRefund = new StoredPendingReferences(store);

    onlyTheRefund.claimDue = () =>
      Promise.resolve([{ transactionId: refund.id, walletId: 'wallet-1' }]);

    const retryOnlyTheRefund = new RetryPendingReferencesUseCase(
      onlyTheRefund,
      unitOfWork,
      processor,
      clock,
      new SequentialIdentifierGenerator('retry'),
      settings,
      telemetry,
    );

    clock.set(retriedAt);

    for (
      let attempt = 0;
      attempt < settings.policy.maximumAttempts;
      attempt += 1
    ) {
      const transactions = store.contents.transactions;
      const waitingRollback = transactions.get(rollback.id);

      if (waitingRollback !== undefined) {
        transactions.set(rollback.id, {
          ...waitingRollback,
          nextReferenceAttemptAt: new Date('2026-11-28T11:00:00.000Z'),
        });
      }

      await retryOnlyTheRefund.execute();
    }

    expect(stored(refund.id).failureCode).toBe(RejectionCode.ReferenceNotFound);
    expect(stored(rollback.id).nextReferenceAttemptAt).toBeUndefined();
  });

  it('rejects by the reference rules once the reference arrives with another amount', async () => {
    const refund = await submit(WagerTransactionKind.Refund, {
      referenceExternalTransactionId: 'late-bet',
    });

    await submit(WagerTransactionKind.Bet, {
      externalTransactionId: 'late-bet',
      money: brl('30.00'),
    });

    const result = await useCase().execute();

    expect(result).toMatchObject({ claimed: 1, rejected: 1 });
    expect(stored(refund.id).failureCode).toBe(RejectionCode.AmountMismatch);
    expect(balance()).toBe('70.00');
  });

  it('rejects a second refund of the same bet as ALREADY_REVERSED', async () => {
    const firstRefund = await submit(WagerTransactionKind.Refund, {
      referenceExternalTransactionId: 'late-bet',
    });
    const secondRefund = await submit(WagerTransactionKind.Refund, {
      referenceExternalTransactionId: 'late-bet',
    });

    await submit(WagerTransactionKind.Bet, {
      externalTransactionId: 'late-bet',
    });

    const result = await useCase().execute();

    expect(result).toMatchObject({ claimed: 2, processed: 1, rejected: 1 });
    expect(stored(firstRefund.id).status).toBe(
      WagerTransactionStatus.Processed,
    );
    expect(stored(secondRefund.id).failureCode).toBe(
      RejectionCode.AlreadyReversed,
    );
    expect(balance()).toBe('100.00');
  });

  it('rejects with AMOUNT_OUT_OF_RANGE when applying the reference would pass the largest balance', async () => {
    seedWallet(maximumAmount);

    const win = await submit(WagerTransactionKind.Win, {
      referenceExternalTransactionId: 'late-bet',
      money: brl('10.00'),
    });

    await submit(WagerTransactionKind.Bet, {
      externalTransactionId: 'late-bet',
      money: brl('1.00'),
    });

    const eventsBefore = store.outboxMessages.length;
    const ledgerEntriesBefore = store.ledgerEntries.length;

    clock.set(retriedAt);

    const result = await useCase().execute();
    const retried = stored(win.id);
    const [rejection] = store.outboxMessages.slice(eventsBefore);
    const rejectionData = rejection?.payload['data'] as
      Record<string, unknown> | undefined;

    expect(result).toMatchObject({ claimed: 1, rejected: 1, failed: 0 });
    expect(retried.status).toBe(WagerTransactionStatus.Rejected);
    expect(retried.failureCode).toBe(RejectionCode.AmountOutOfRange);
    expect(retried.observedBalance?.amount).toBe('999999999999999998.99');
    expect(retried.nextReferenceAttemptAt).toBeUndefined();
    expect(store.ledgerEntries).toHaveLength(ledgerEntriesBefore);
    expect(balance()).toBe('999999999999999998.99');
    expect(eventTypesAfter(eventsBefore)).toEqual(['WagerTransactionRejected']);
    expect(rejectionData?.['failureCode']).toBe(RejectionCode.AmountOutOfRange);
  });

  it('lets any other unexpected error fail only that claim', async () => {
    const refund = await submit(WagerTransactionKind.Refund, {
      referenceExternalTransactionId: 'late-bet',
    });
    const failingProcessor = new WagerTransactionProcessor(
      clock,
      new SequentialIdentifierGenerator('generated'),
    );

    failingProcessor.process = () =>
      Promise.reject(new Error('unexpected failure'));

    const result = await new RetryPendingReferencesUseCase(
      pendingReferences,
      unitOfWork,
      failingProcessor,
      clock,
      new SequentialIdentifierGenerator('retry'),
      settings,
      telemetry,
    ).execute();

    expect(result).toMatchObject({
      claimed: 1,
      failed: 1,
      failureReasons: ['Error: unexpected failure'],
    });
    expect(stored(refund.id).status).toBe(
      WagerTransactionStatus.PendingReference,
    );
  });

  it('skips a claim whose transaction already finished or does not exist', async () => {
    const bet = await submit(WagerTransactionKind.Bet);

    pendingReferences.extraClaims = [
      { transactionId: bet.id, walletId: 'wallet-1' },
      { transactionId: 'unknown-transaction', walletId: 'wallet-1' },
      { transactionId: bet.id, walletId: 'unknown-wallet' },
    ];

    const result = await useCase().execute();

    expect(result).toMatchObject({ claimed: 3, alreadyFinished: 3 });
    expect(stored(bet.id).status).toBe(WagerTransactionStatus.Processed);
    expect(balance()).toBe('75.00');
  });

  it('keeps going when one claim fails, undoes only that one and reports why', async () => {
    const failing = await submit(WagerTransactionKind.Refund, {
      referenceExternalTransactionId: 'late-bet',
    });
    const succeeding = await submit(WagerTransactionKind.Refund, {
      referenceExternalTransactionId: 'other-late-bet',
    });

    await submit(WagerTransactionKind.Bet, {
      externalTransactionId: 'late-bet',
    });
    await submit(WagerTransactionKind.Bet, {
      externalTransactionId: 'other-late-bet',
    });

    const result = await useCase(new UnitOfWorkFailingOn(store, 1)).execute();

    expect(result).toMatchObject({
      claimed: 2,
      processed: 1,
      failed: 1,
      failureReasons: ['Error: the database went away'],
    });
    expect(stored(failing.id).status).toBe(
      WagerTransactionStatus.PendingReference,
    );
    expect(stored(failing.id).referenceAttempts).toBe(0);
    expect(stored(succeeding.id).status).toBe(WagerTransactionStatus.Processed);
    expect(balance()).toBe('75.00');
  });

  it('counts the attempts still waiting for their reference as pending reference retries', async () => {
    await submit(WagerTransactionKind.Refund, {
      referenceExternalTransactionId: 'missing-bet',
    });
    await submit(WagerTransactionKind.Refund, {
      referenceExternalTransactionId: 'other-missing-bet',
    });

    await useCase().execute();

    expect(telemetry.retries).toEqual([
      { source: 'pending_reference', count: 2 },
    ]);
  });

  it('counts no retry when every pending reference finished', async () => {
    await submit(WagerTransactionKind.Refund, {
      referenceExternalTransactionId: 'late-bet',
    });
    await submit(WagerTransactionKind.Bet, {
      externalTransactionId: 'late-bet',
    });

    await useCase().execute();

    expect(telemetry.retries).toEqual([]);
  });
});
