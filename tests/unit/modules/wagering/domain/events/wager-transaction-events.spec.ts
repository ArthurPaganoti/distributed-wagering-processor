import { describe, expect, it } from 'bun:test';
import { InvalidEventSourceError } from '../../../../../../src/integration/contracts/errors/invalid-event-source.error.js';
import type { EventContext } from '../../../../../../src/integration/contracts/integration-event.js';
import {
  type CreateWagerTransactionProps,
  WagerTransaction,
} from '../../../../../../src/modules/wagering/domain/entities/wager-transaction.js';
import type { WagerTransactionEventData } from '../../../../../../src/modules/wagering/domain/events/wager-transaction-event-data.js';
import { WagerTransactionPendingReference } from '../../../../../../src/modules/wagering/domain/events/wager-transaction-pending-reference.event.js';
import { WagerTransactionProcessed } from '../../../../../../src/modules/wagering/domain/events/wager-transaction-processed.event.js';
import { WagerTransactionRejected } from '../../../../../../src/modules/wagering/domain/events/wager-transaction-rejected.event.js';
import {
  InfrastructureFailureCode,
  RejectionCode,
} from '../../../../../../src/modules/wagering/domain/value-objects/failure-code.js';
import {
  WagerTransactionStatus,
  type WagerTransactionStatus as Status,
} from '../../../../../../src/modules/wagering/domain/value-objects/wager-transaction-status.js';
import { Money } from '../../../../../../src/shared/domain/money/money.js';

function brl(amount: string): Money {
  return Money.from({ amount, currency: 'BRL' });
}

const createdAt = new Date('2026-11-28T12:00:00.000Z');
const processedAt = new Date('2026-11-28T12:00:01.000Z');

const context: EventContext = {
  eventId: 'event-1',
  correlationId: 'correlation-1',
  causationId: 'message-1',
  occurredAt: processedAt,
};

function createTransaction(
  overrides: Partial<CreateWagerTransactionProps> = {},
): WagerTransaction {
  return WagerTransaction.create({
    id: 'transaction-1',
    providerId: 'provider-a',
    externalTransactionId: 'external-1',
    idempotencyKey: 'provider-a:external-1',
    payloadHash: 'payload-hash',
    walletId: 'wallet-1',
    playerId: 'player-1',
    roundId: 'round-1',
    gameId: 'game-1',
    kind: 'BET',
    money: brl('25.00'),
    referenceExternalTransactionId: undefined,
    createdAt,
    ...overrides,
  });
}

function createRefund(): WagerTransaction {
  return createTransaction({
    kind: 'REFUND',
    referenceExternalTransactionId: 'external-bet',
  });
}

const transactionData: WagerTransactionEventData = {
  transactionId: 'transaction-1',
  providerId: 'provider-a',
  externalTransactionId: 'external-1',
  walletId: 'wallet-1',
  playerId: 'player-1',
  roundId: 'round-1',
  gameId: 'game-1',
  kind: 'BET',
  money: { amount: '25.00', currency: 'BRL' },
  referenceExternalTransactionId: null,
};

function transactionInStatus(
  status: Status,
  overrides: {
    failureCode?: WagerTransaction['failureCode'];
    observedBalance?: Money;
    processedAt?: Date;
  } = {},
): WagerTransaction {
  return WagerTransaction.rehydrate({
    id: 'transaction-1',
    providerId: 'provider-a',
    externalTransactionId: 'external-1',
    idempotencyKey: 'provider-a:external-1',
    payloadHash: 'payload-hash',
    walletId: 'wallet-1',
    playerId: 'player-1',
    roundId: 'round-1',
    gameId: 'game-1',
    kind: 'BET',
    money: brl('25.00'),
    referenceExternalTransactionId: undefined,
    createdAt,
    status,
    referenceTransactionId: undefined,
    failureCode: overrides.failureCode,
    observedBalance: overrides.observedBalance,
    processedAt: overrides.processedAt,
    referenceAttempts: 0,
    nextReferenceAttemptAt: undefined,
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

const nonProcessedStatuses: readonly Status[] = [
  'PENDING',
  'PENDING_REFERENCE',
  'REJECTED',
  'FAILED',
];

describe('WagerTransactionProcessed', () => {
  it('describes a processed transaction with the balance observed at that moment', () => {
    const transaction = createTransaction();

    transaction.markProcessed({
      referenceTransactionId: undefined,
      observedBalance: brl('75.00'),
      processedAt,
    });

    const event = WagerTransactionProcessed.from(transaction, context);

    expect(event.eventType).toBe('WagerTransactionProcessed');
    expect(event.version).toBe(1);
    expect(event.aggregateId).toBe('transaction-1');
    expect(event.correlationId).toBe('correlation-1');
    expect(event.causationId).toBe('message-1');
    expect(event.data).toEqual({
      ...transactionData,
      referenceTransactionId: null,
      balance: { amount: '75.00', currency: 'BRL' },
      processedAt: '2026-11-28T12:00:01.000Z',
    });
  });

  it('describes a processed loss, which does not move the balance', () => {
    const loss = createTransaction({ kind: 'LOSS' });

    loss.markProcessed({
      referenceTransactionId: undefined,
      observedBalance: brl('100.00'),
      processedAt,
    });

    const event = WagerTransactionProcessed.from(loss, context);

    expect(event.data.kind).toBe('LOSS');
    expect(event.data.balance).toEqual({ amount: '100.00', currency: 'BRL' });
  });

  it('carries both the external and the internal id of the reference', () => {
    const refund = createRefund();

    refund.markProcessed({
      referenceTransactionId: 'transaction-bet',
      observedBalance: brl('100.00'),
      processedAt,
    });

    const event = WagerTransactionProcessed.from(refund, context);

    expect(event.data.referenceExternalTransactionId).toBe('external-bet');
    expect(event.data.referenceTransactionId).toBe('transaction-bet');
  });

  it.each(nonProcessedStatuses)(
    'refuses a transaction that is %s',
    (status) => {
      const error = captureError(() =>
        WagerTransactionProcessed.from(transactionInStatus(status), context),
      );

      expect(error).toBeInstanceOf(InvalidEventSourceError);
      expect((error as InvalidEventSourceError).reason).toBe(
        `transaction transaction-1 is ${status}, not PROCESSED`,
      );
    },
  );

  it.each([
    ['the observed balance', { processedAt }],
    ['the processing time', { observedBalance: brl('75.00') }],
  ])(
    'refuses a processed transaction without %s',
    (_description, overrides) => {
      const error = captureError(() =>
        WagerTransactionProcessed.from(
          transactionInStatus('PROCESSED', overrides),
          context,
        ),
      );

      expect(error).toBeInstanceOf(InvalidEventSourceError);
      expect((error as InvalidEventSourceError).reason).toBe(
        'transaction transaction-1 has no recorded balance or processing time',
      );
    },
  );
});

describe('WagerTransactionRejected', () => {
  it('describes a rejection with its code and the balance observed at that moment', () => {
    const transaction = createTransaction();

    transaction.reject(RejectionCode.InsufficientFunds, brl('20.00'));

    const event = WagerTransactionRejected.from(transaction, context);

    expect(event.eventType).toBe('WagerTransactionRejected');
    expect(event.version).toBe(1);
    expect(event.aggregateId).toBe('transaction-1');
    expect(event.data).toEqual({
      ...transactionData,
      failureCode: 'INSUFFICIENT_FUNDS',
      balance: { amount: '20.00', currency: 'BRL' },
    });
  });

  it('describes a rejection without a balance when there is none', () => {
    const refund = createRefund();

    refund.markPendingReference();
    refund.reject(RejectionCode.ReferenceNotFound);

    const event = WagerTransactionRejected.from(refund, context);

    expect(event.data.failureCode).toBe('REFERENCE_NOT_FOUND');
    expect(event.data.balance).toBeNull();
    expect(event.data.referenceExternalTransactionId).toBe('external-bet');
  });

  it.each(['PENDING', 'PENDING_REFERENCE', 'PROCESSED', 'FAILED'] as const)(
    'refuses a transaction that is %s',
    (status) => {
      const error = captureError(() =>
        WagerTransactionRejected.from(
          transactionInStatus(status, {
            failureCode: RejectionCode.InsufficientFunds,
          }),
          context,
        ),
      );

      expect(error).toBeInstanceOf(InvalidEventSourceError);
      expect((error as InvalidEventSourceError).reason).toBe(
        `transaction transaction-1 is ${status}, not REJECTED`,
      );
    },
  );

  it.each([
    ['no failure code', undefined],
    [
      'an infrastructure failure code',
      InfrastructureFailureCode.ProcessingFailed,
    ],
  ])('refuses a rejected transaction with %s', (_description, failureCode) => {
    const error = captureError(() =>
      WagerTransactionRejected.from(
        transactionInStatus(WagerTransactionStatus.Rejected, { failureCode }),
        context,
      ),
    );

    expect(error).toBeInstanceOf(InvalidEventSourceError);
    expect((error as InvalidEventSourceError).reason).toBe(
      'transaction transaction-1 has no business rejection code',
    );
  });
});

describe('WagerTransactionPendingReference', () => {
  it('describes a transaction waiting for its reference', () => {
    const refund = createRefund();

    refund.markPendingReference();

    const event = WagerTransactionPendingReference.from(refund, context);

    expect(event.eventType).toBe('WagerTransactionPendingReference');
    expect(event.version).toBe(1);
    expect(event.aggregateId).toBe('transaction-1');
    expect(event.data).toEqual({
      ...transactionData,
      kind: 'REFUND',
      referenceExternalTransactionId: 'external-bet',
    });
  });

  it.each(['PENDING', 'PROCESSED', 'REJECTED', 'FAILED'] as const)(
    'refuses a transaction that is %s',
    (status) => {
      const error = captureError(() =>
        WagerTransactionPendingReference.from(
          transactionInStatus(status),
          context,
        ),
      );

      expect(error).toBeInstanceOf(InvalidEventSourceError);
      expect((error as InvalidEventSourceError).reason).toBe(
        `transaction transaction-1 is ${status}, not PENDING_REFERENCE`,
      );
    },
  );
});

describe('wager transaction events', () => {
  it('serialize to stable json without money instances', () => {
    const transaction = createTransaction();

    transaction.markProcessed({
      referenceTransactionId: undefined,
      observedBalance: brl('75.00'),
      processedAt,
    });

    const serialized = JSON.parse(
      JSON.stringify(WagerTransactionProcessed.from(transaction, context)),
    ) as Record<string, unknown>;

    expect(serialized).toEqual({
      eventId: 'event-1',
      eventType: 'WagerTransactionProcessed',
      aggregateId: 'transaction-1',
      correlationId: 'correlation-1',
      causationId: 'message-1',
      occurredAt: '2026-11-28T12:00:01.000Z',
      version: 1,
      data: {
        ...transactionData,
        referenceTransactionId: null,
        balance: { amount: '75.00', currency: 'BRL' },
        processedAt: '2026-11-28T12:00:01.000Z',
      },
    });
  });
});
