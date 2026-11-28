import { beforeEach, describe, expect, it } from 'bun:test';
import { InboxMessageConflictError } from '../../../../src/integration/application/errors/inbox-message-conflict.error.js';
import { ExternalTransactionConflictError } from '../../../../src/modules/wagering/application/errors/external-transaction-conflict.error.js';
import { WagerTransactionProcessor } from '../../../../src/modules/wagering/application/services/wager-transaction-processor.js';
import {
  FailureRecording,
  RecordWagerTransactionFailureUseCase,
} from '../../../../src/modules/wagering/application/use-cases/record-wager-transaction-failure/record-wager-transaction-failure.use-case.js';
import {
  type SubmitWagerTransactionCommand,
  SubmitWagerTransactionUseCase,
} from '../../../../src/modules/wagering/application/use-cases/submit-wager-transaction/submit-wager-transaction.use-case.js';
import { KindNotSubmittableError } from '../../../../src/modules/wagering/domain/errors/kind-not-submittable.error.js';
import { InfrastructureFailureCode } from '../../../../src/modules/wagering/domain/value-objects/failure-code.js';
import { WagerTransactionKind } from '../../../../src/modules/wagering/domain/value-objects/wager-transaction-kind.js';
import { WagerTransactionStatus } from '../../../../src/modules/wagering/domain/value-objects/wager-transaction-status.js';
import { WalletNotFoundError } from '../../../../src/modules/wallet/application/errors/wallet-not-found.error.js';
import { Wallet } from '../../../../src/modules/wallet/domain/entities/wallet.js';
import { Money } from '../../../../src/shared/domain/money/money.js';
import {
  FixedClock,
  InMemoryWageringStore,
  InMemoryWageringUnitOfWork,
  SequentialIdentifierGenerator,
} from '../../../support/in-memory-wagering.js';
import { RecordingTelemetry } from '../../../support/recording-telemetry.js';
import { rejectionOf } from '../../../support/rejection.js';

function brl(amount: string): Money {
  return Money.from({ amount, currency: 'BRL' });
}

const now = new Date('2026-11-28T10:00:00.000Z');

let store: InMemoryWageringStore;
let submit: SubmitWagerTransactionUseCase;
let recordFailure: RecordWagerTransactionFailureUseCase;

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
    money: brl('25.00'),
    referenceExternalTransactionId: undefined,
    authenticatedProviderId: undefined,
    correlationId: 'message-1',
    causationId: 'message-1',
    delivery: {
      consumerName: 'consumer-1',
      messageId: 'message-1',
      payloadHash: 'hash-1',
    },
    ...overrides,
  };
}

beforeEach(() => {
  store = new InMemoryWageringStore();

  const unitOfWork = new InMemoryWageringUnitOfWork(store);
  const clock = new FixedClock(now);
  const identifiers = new SequentialIdentifierGenerator('generated');

  submit = new SubmitWagerTransactionUseCase(
    unitOfWork,
    new WagerTransactionProcessor(clock, identifiers),
    clock,
    identifiers,
    new RecordingTelemetry(),
  );
  recordFailure = new RecordWagerTransactionFailureUseCase(
    unitOfWork,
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
      createdAt: now,
      updatedAt: now,
    }),
  );
});

describe('SubmitWagerTransactionUseCase with a queue delivery', () => {
  it('records the message in the inbox as processed together with the transaction', async () => {
    const result = await submit.execute(command());

    expect(result.status).toBe(WagerTransactionStatus.Processed);

    const inbox = store.inboxMessage('consumer-1', 'message-1');

    expect(inbox?.payloadHash).toBe('hash-1');
    expect(inbox?.receivedAt).toEqual(now);
    expect(inbox?.processedAt).toEqual(now);
    expect(store.ledgerEntries).toHaveLength(1);
  });

  it('uses the message as the causation of the events', async () => {
    await submit.execute(command());

    for (const message of store.outboxMessages) {
      expect(message.payload['causationId']).toBe('message-1');
    }
  });

  it('answers a redelivery with the stored outcome and changes nothing', async () => {
    const original = await submit.execute(command());
    const messagesBefore = store.outboxMessages.length;

    const redelivery = await submit.execute(command());

    expect(redelivery).toEqual({ ...original, idempotentReplay: true });
    expect(store.ledgerEntries).toHaveLength(1);
    expect(store.outboxMessages).toHaveLength(messagesBefore);
  });

  it('refuses a message id that comes back with another content', async () => {
    await submit.execute(command());

    const error = await rejectionOf(
      submit.execute(
        command({
          delivery: {
            consumerName: 'consumer-1',
            messageId: 'message-1',
            payloadHash: 'hash-2',
          },
        }),
      ),
    );

    expect(error).toBeInstanceOf(InboxMessageConflictError);
  });

  it('keeps the inbox per consumer', async () => {
    await submit.execute(command());

    const other = await submit.execute(
      command({
        delivery: {
          consumerName: 'consumer-2',
          messageId: 'message-1',
          payloadHash: 'hash-1',
        },
      }),
    );

    expect(other.idempotentReplay).toBe(true);
    expect(store.inboxMessage('consumer-2', 'message-1')?.isProcessed()).toBe(
      true,
    );
  });

  it('records a new message for a key that was already used as a replay', async () => {
    await submit.execute(command({ delivery: undefined }));

    const replay = await submit.execute(command());

    expect(replay.idempotentReplay).toBe(true);
    expect(store.inboxMessage('consumer-1', 'message-1')?.isProcessed()).toBe(
      true,
    );
  });

  it('keeps nothing in the inbox when the processing fails', async () => {
    const error = await rejectionOf(
      submit.execute(command({ walletId: 'wallet-that-does-not-exist' })),
    );

    expect(error).toBeInstanceOf(WalletNotFoundError);
    expect(store.inboxMessage('consumer-1', 'message-1')).toBeUndefined();
  });

  it('works without a delivery for the http entry', async () => {
    await submit.execute(command({ delivery: undefined }));

    expect(store.contents.inboxMessages.size).toBe(0);
  });
});

describe('RecordWagerTransactionFailureUseCase', () => {
  it('records the transaction as failed and the message as processed', async () => {
    expect(await recordFailure.execute(command())).toBe(
      FailureRecording.Recorded,
    );

    const [transaction] = store.transactions();

    expect(transaction?.status).toBe(WagerTransactionStatus.Failed);
    expect(transaction?.failureCode).toBe(
      InfrastructureFailureCode.ProcessingFailed,
    );
    expect(transaction?.observedBalance).toBeUndefined();
    expect(store.inboxMessage('consumer-1', 'message-1')?.isProcessed()).toBe(
      true,
    );
    expect(store.ledgerEntries).toHaveLength(0);
    expect(store.wallet('wallet-1')?.balance.equals(brl('100.00'))).toBe(true);
  });

  it('makes the transactions that wait for the failed one due', async () => {
    const refund = await submit.execute(
      command({
        idempotencyKey: 'provider-a:refund-1',
        externalTransactionId: 'refund-1',
        kind: WagerTransactionKind.Refund,
        referenceExternalTransactionId: 'transaction-1',
        delivery: undefined,
      }),
    );
    const transactions = store.contents.transactions;
    const waiting = transactions.get(refund.transactionId);

    if (waiting === undefined) {
      throw new Error('missing fixture');
    }

    transactions.set(refund.transactionId, {
      ...waiting,
      nextReferenceAttemptAt: new Date('2026-11-28T11:00:00.000Z'),
    });

    await recordFailure.execute(command());

    expect(
      store.transaction(refund.transactionId)?.nextReferenceAttemptAt,
    ).toBeUndefined();
  });

  it('makes a later submission of the same message a redelivery of the failure', async () => {
    await recordFailure.execute(command());

    const redelivery = await submit.execute(command());

    expect(redelivery.status).toBe(WagerTransactionStatus.Failed);
    expect(redelivery.failureCode).toBe(
      InfrastructureFailureCode.ProcessingFailed,
    );
    expect(redelivery.idempotentReplay).toBe(true);
    expect(store.ledgerEntries).toHaveLength(0);
  });

  it('does nothing when the message was already received', async () => {
    await submit.execute(command());

    expect(await recordFailure.execute(command())).toBe(
      FailureRecording.AlreadyReceived,
    );
    expect(store.transactions()[0]?.status).toBe(
      WagerTransactionStatus.Processed,
    );
  });

  it('keeps the transaction that already exists for the key', async () => {
    await submit.execute(command({ delivery: undefined }));

    expect(await recordFailure.execute(command())).toBe(
      FailureRecording.TransactionAlreadyExists,
    );
    expect(store.transactions()).toHaveLength(1);
    expect(store.transactions()[0]?.status).toBe(
      WagerTransactionStatus.Processed,
    );
    expect(store.inboxMessage('consumer-1', 'message-1')?.isProcessed()).toBe(
      true,
    );
  });

  it('records a failure without a delivery', async () => {
    expect(await recordFailure.execute(command({ delivery: undefined }))).toBe(
      FailureRecording.Recorded,
    );
    expect(store.contents.inboxMessages.size).toBe(0);
  });

  it('lets an external id conflict through and keeps nothing', async () => {
    await submit.execute(command({ delivery: undefined }));

    const error = await rejectionOf(
      recordFailure.execute(command({ idempotencyKey: 'another-key' })),
    );

    expect(error).toBeInstanceOf(ExternalTransactionConflictError);
    expect(store.contents.inboxMessages.size).toBe(0);
  });

  it('refuses a transaction that could never exist', async () => {
    const error = await rejectionOf(
      recordFailure.execute(command({ kind: WagerTransactionKind.Opening })),
    );

    expect(error).toBeInstanceOf(KindNotSubmittableError);
    expect(store.transactions()).toHaveLength(0);
  });
});
