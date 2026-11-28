import { describe, expect, it } from 'bun:test';
import {
  type CreateWagerTransactionProps,
  describeOpeningPayload,
  internalProviderId,
  WagerTransaction,
  type WagerTransactionState,
} from '../../../../../../src/modules/wagering/domain/entities/wager-transaction.js';
import { InvalidTransactionAmountError } from '../../../../../../src/modules/wagering/domain/errors/invalid-transaction-amount.error.js';
import { InvalidTransactionStateError } from '../../../../../../src/modules/wagering/domain/errors/invalid-transaction-state.error.js';
import { KindNotSubmittableError } from '../../../../../../src/modules/wagering/domain/errors/kind-not-submittable.error.js';
import { NoLedgerEffectError } from '../../../../../../src/modules/wagering/domain/errors/no-ledger-effect.error.js';
import { NotWaitingForReferenceError } from '../../../../../../src/modules/wagering/domain/errors/not-waiting-for-reference.error.js';
import { ReferenceNotAllowedError } from '../../../../../../src/modules/wagering/domain/errors/reference-not-allowed.error.js';
import { ReferenceRequiredError } from '../../../../../../src/modules/wagering/domain/errors/reference-required.error.js';
import { ReservedProviderError } from '../../../../../../src/modules/wagering/domain/errors/reserved-provider.error.js';
import { ReferenceOutcome } from '../../../../../../src/modules/wagering/domain/services/reference-evaluation.js';
import type { ReferenceRetryPolicy } from '../../../../../../src/modules/wagering/domain/services/reference-retry-policy.js';
import {
  InfrastructureFailureCode,
  RejectionCode,
} from '../../../../../../src/modules/wagering/domain/value-objects/failure-code.js';
import {
  WagerTransactionKind,
  type WagerTransactionKind as Kind,
} from '../../../../../../src/modules/wagering/domain/value-objects/wager-transaction-kind.js';
import {
  WagerTransactionStatus,
  type WagerTransactionStatus as Status,
} from '../../../../../../src/modules/wagering/domain/value-objects/wager-transaction-status.js';
import { LedgerDirection } from '../../../../../../src/modules/wallet/domain/value-objects/ledger-direction.js';
import { Money } from '../../../../../../src/shared/domain/money/money.js';

function brl(amount: string): Money {
  return Money.from({ amount, currency: 'BRL' });
}

function usd(amount: string): Money {
  return Money.from({ amount, currency: 'USD' });
}

const createdAt = new Date('2026-11-28T12:00:00.000Z');
const processedAt = new Date('2026-11-28T12:00:01.000Z');

const kindsWithReference: readonly Kind[] = [
  'WIN',
  'LOSS',
  'REFUND',
  'ROLLBACK',
];

function transactionProps(
  overrides: Partial<CreateWagerTransactionProps> = {},
): CreateWagerTransactionProps {
  const kind = overrides.kind ?? WagerTransactionKind.Bet;

  return {
    id: `transaction-${kind.toLowerCase()}`,
    providerId: 'provider-a',
    externalTransactionId: `external-${kind.toLowerCase()}`,
    idempotencyKey: `provider-a:external-${kind.toLowerCase()}`,
    payloadHash: 'payload-hash',
    walletId: 'wallet-1',
    playerId: 'player-1',
    roundId: 'round-1',
    gameId: 'game-1',
    kind,
    money: brl('25.00'),
    referenceExternalTransactionId: kindsWithReference.includes(kind)
      ? 'external-bet'
      : undefined,
    createdAt,
    ...overrides,
  };
}

function createTransaction(
  overrides: Partial<CreateWagerTransactionProps> = {},
): WagerTransaction {
  return WagerTransaction.create(transactionProps(overrides));
}

function transactionInStatus(
  status: Status,
  overrides: Partial<CreateWagerTransactionProps> = {},
): WagerTransaction {
  const props = transactionProps(overrides);

  return WagerTransaction.rehydrate({
    ...props,
    id: `stored-${props.id}`,
    status,
    referenceTransactionId: undefined,
    failureCode: undefined,
    observedBalance: undefined,
    processedAt: undefined,
    referenceAttempts: 0,
    nextReferenceAttemptAt: undefined,
  });
}

function processedBet(
  overrides: Partial<CreateWagerTransactionProps> = {},
): WagerTransaction {
  return transactionInStatus(WagerTransactionStatus.Processed, {
    kind: WagerTransactionKind.Bet,
    ...overrides,
  });
}

function processedOutcome(referenceTransactionId?: string) {
  return {
    referenceTransactionId,
    observedBalance: brl('75.00'),
    processedAt,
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

describe('WagerTransaction', () => {
  describe('create', () => {
    it('creates a pending transaction with every field it received', () => {
      const transaction = createTransaction();

      expect(transaction.id).toBe('transaction-bet');
      expect(transaction.providerId).toBe('provider-a');
      expect(transaction.externalTransactionId).toBe('external-bet');
      expect(transaction.idempotencyKey).toBe('provider-a:external-bet');
      expect(transaction.payloadHash).toBe('payload-hash');
      expect(transaction.walletId).toBe('wallet-1');
      expect(transaction.playerId).toBe('player-1');
      expect(transaction.roundId).toBe('round-1');
      expect(transaction.gameId).toBe('game-1');
      expect(transaction.kind).toBe(WagerTransactionKind.Bet);
      expect(transaction.money.equals(brl('25.00'))).toBe(true);
      expect(transaction.referenceExternalTransactionId).toBeUndefined();
      expect(transaction.createdAt).toEqual(createdAt);
      expect(transaction.status).toBe(WagerTransactionStatus.Pending);
      expect(transaction.referenceTransactionId).toBeUndefined();
      expect(transaction.failureCode).toBeUndefined();
      expect(transaction.observedBalance).toBeUndefined();
      expect(transaction.processedAt).toBeUndefined();
    });

    it.each(['BET', 'WIN', 'LOSS', 'REFUND', 'ROLLBACK'] as const)(
      'accepts a %s submitted by a provider',
      (kind) => {
        expect(createTransaction({ kind }).kind).toBe(kind);
      },
    );

    it('refuses an opening, which is internal', () => {
      const error = captureError(() =>
        createTransaction({ kind: WagerTransactionKind.Opening }),
      );

      expect(error).toBeInstanceOf(KindNotSubmittableError);
      expect((error as KindNotSubmittableError).kind).toBe('OPENING');
    });

    it('refuses the provider reserved for internal transactions', () => {
      const error = captureError(() =>
        createTransaction({ providerId: internalProviderId }),
      );

      expect(error).toBeInstanceOf(ReservedProviderError);
      expect((error as ReservedProviderError).providerId).toBe('internal');
    });

    it.each(['BET', 'WIN', 'REFUND', 'ROLLBACK'] as const)(
      'refuses a %s with a zero amount',
      (kind) => {
        expect(() => createTransaction({ kind, money: brl('0.00') })).toThrow(
          InvalidTransactionAmountError,
        );
      },
    );

    it('accepts a loss with a zero amount', () => {
      expect(
        createTransaction({ kind: 'LOSS', money: brl('0.00') }).money.isZero(),
      ).toBe(true);
    });

    it.each(['BET', 'WIN', 'LOSS', 'REFUND', 'ROLLBACK'] as const)(
      'refuses a %s with a negative amount',
      (kind) => {
        expect(() =>
          createTransaction({ kind, money: brl('1.00').negate() }),
        ).toThrow(InvalidTransactionAmountError);
      },
    );

    it.each(['REFUND', 'ROLLBACK'] as const)(
      'refuses a %s without a reference',
      (kind) => {
        const error = captureError(() =>
          createTransaction({
            kind,
            referenceExternalTransactionId: undefined,
          }),
        );

        expect(error).toBeInstanceOf(ReferenceRequiredError);
        expect((error as ReferenceRequiredError).kind).toBe(kind);
      },
    );

    it('refuses a bet with a reference', () => {
      const error = captureError(() =>
        createTransaction({
          kind: 'BET',
          referenceExternalTransactionId: 'external-other',
        }),
      );

      expect(error).toBeInstanceOf(ReferenceNotAllowedError);
      expect((error as ReferenceNotAllowedError).kind).toBe('BET');
    });

    it.each(['WIN', 'LOSS'] as const)(
      'accepts a %s with or without a reference',
      (kind) => {
        expect(createTransaction({ kind }).referenceExternalTransactionId).toBe(
          'external-bet',
        );
        expect(
          createTransaction({ kind, referenceExternalTransactionId: undefined })
            .referenceExternalTransactionId,
        ).toBeUndefined();
      },
    );

    it('keeps its own copy of the creation date', () => {
      const receivedDate = new Date(createdAt.getTime());
      const transaction = createTransaction({ createdAt: receivedDate });

      receivedDate.setUTCFullYear(2000);

      expect(transaction.createdAt).toEqual(createdAt);
    });
  });

  describe('createOpening', () => {
    const openingProps = {
      id: 'transaction-opening',
      walletId: 'wallet-1',
      playerId: 'player-1',
      money: brl('1000.00'),
      payloadHash: 'opening-hash',
      createdAt,
    };

    it('creates a pending internal opening for the wallet', () => {
      const opening = WagerTransaction.createOpening(openingProps);

      expect(opening.id).toBe('transaction-opening');
      expect(opening.kind).toBe(WagerTransactionKind.Opening);
      expect(opening.providerId).toBe(internalProviderId);
      expect(opening.externalTransactionId).toBe('opening:wallet-1');
      expect(opening.idempotencyKey).toBe('opening:wallet-1');
      expect(opening.roundId).toBe('opening:wallet-1');
      expect(opening.gameId).toBe('opening:wallet-1');
      expect(opening.payloadHash).toBe('opening-hash');
      expect(opening.walletId).toBe('wallet-1');
      expect(opening.playerId).toBe('player-1');
      expect(opening.money.equals(brl('1000.00'))).toBe(true);
      expect(opening.referenceExternalTransactionId).toBeUndefined();
      expect(opening.createdAt).toEqual(createdAt);
      expect(opening.status).toBe(WagerTransactionStatus.Pending);
    });

    it('credits the wallet', () => {
      expect(
        WagerTransaction.createOpening(openingProps).ledgerDirectionFor(),
      ).toBe(LedgerDirection.Credit);
    });

    it('can be processed like any other transaction', () => {
      const opening = WagerTransaction.createOpening(openingProps);

      opening.markProcessed({
        referenceTransactionId: undefined,
        observedBalance: brl('1000.00'),
        processedAt,
      });

      expect(opening.status).toBe(WagerTransactionStatus.Processed);
    });

    it.each([
      ['zero', brl('0.00')],
      ['negative', brl('1.00').negate()],
    ])('refuses a %s amount', (_description, money) => {
      expect(() =>
        WagerTransaction.createOpening({ ...openingProps, money }),
      ).toThrow(InvalidTransactionAmountError);
    });
  });

  describe('describeOpeningPayload', () => {
    it('describes the business fields of the opening of a wallet', () => {
      const money = brl('1000.00');

      expect(
        describeOpeningPayload({
          walletId: 'wallet-1',
          playerId: 'player-1',
          money,
        }),
      ).toEqual({
        providerId: internalProviderId,
        externalTransactionId: 'opening:wallet-1',
        playerId: 'player-1',
        walletId: 'wallet-1',
        roundId: 'opening:wallet-1',
        gameId: 'opening:wallet-1',
        kind: WagerTransactionKind.Opening,
        money,
        referenceExternalTransactionId: undefined,
      });
    });

    it('matches the fields of the opening transaction', () => {
      const props = {
        id: 'transaction-opening',
        walletId: 'wallet-1',
        playerId: 'player-1',
        money: brl('1000.00'),
        payloadHash: 'opening-hash',
        createdAt,
      };
      const opening = WagerTransaction.createOpening(props);
      const payload = describeOpeningPayload(props);

      expect(opening.providerId).toBe(payload.providerId);
      expect(opening.externalTransactionId).toBe(payload.externalTransactionId);
      expect(opening.roundId).toBe(payload.roundId);
      expect(opening.gameId).toBe(payload.gameId);
      expect(opening.kind).toBe(payload.kind);
    });
  });

  describe('rehydrate', () => {
    const state: WagerTransactionState = {
      ...transactionProps({ kind: 'REFUND' }),
      status: WagerTransactionStatus.Processed,
      referenceTransactionId: 'transaction-bet',
      failureCode: undefined,
      observedBalance: brl('125.00'),
      processedAt,
      referenceAttempts: 2,
      nextReferenceAttemptAt: undefined,
    };

    it('rebuilds a stored transaction with every field', () => {
      const transaction = WagerTransaction.rehydrate(state);

      expect(transaction.id).toBe('transaction-refund');
      expect(transaction.kind).toBe(WagerTransactionKind.Refund);
      expect(transaction.referenceExternalTransactionId).toBe('external-bet');
      expect(transaction.status).toBe(WagerTransactionStatus.Processed);
      expect(transaction.referenceTransactionId).toBe('transaction-bet');
      expect(transaction.failureCode).toBeUndefined();
      expect(transaction.observedBalance?.equals(brl('125.00'))).toBe(true);
      expect(transaction.processedAt).toEqual(processedAt);
      expect(transaction.createdAt).toEqual(createdAt);
      expect(transaction.referenceAttempts).toBe(2);
      expect(transaction.nextReferenceAttemptAt).toBeUndefined();
    });

    it('rebuilds a transaction waiting for its reference with the next attempt', () => {
      const nextReferenceAttemptAt = new Date('2026-11-28T12:00:05.000Z');
      const transaction = WagerTransaction.rehydrate({
        ...state,
        status: WagerTransactionStatus.PendingReference,
        referenceTransactionId: undefined,
        observedBalance: undefined,
        processedAt: undefined,
        nextReferenceAttemptAt,
      });

      expect(transaction.nextReferenceAttemptAt).toEqual(
        nextReferenceAttemptAt,
      );
      expect(transaction.nextReferenceAttemptAt).not.toBe(
        nextReferenceAttemptAt,
      );
    });

    it('rebuilds a rejected transaction with its failure code', () => {
      const transaction = WagerTransaction.rehydrate({
        ...state,
        status: WagerTransactionStatus.Rejected,
        referenceTransactionId: undefined,
        failureCode: RejectionCode.AlreadyReversed,
        processedAt: undefined,
      });

      expect(transaction.failureCode).toBe('ALREADY_REVERSED');
      expect(transaction.processedAt).toBeUndefined();
    });

    it('does not validate again what was already persisted', () => {
      expect(() =>
        WagerTransaction.rehydrate({
          ...state,
          kind: WagerTransactionKind.Opening,
          providerId: internalProviderId,
          money: brl('0.00'),
        }),
      ).not.toThrow();
    });

    it('keeps its own copies of the stored dates', () => {
      const storedCreatedAt = new Date(createdAt.getTime());
      const storedProcessedAt = new Date(processedAt.getTime());
      const transaction = WagerTransaction.rehydrate({
        ...state,
        createdAt: storedCreatedAt,
        processedAt: storedProcessedAt,
      });

      storedCreatedAt.setUTCFullYear(2000);
      storedProcessedAt.setUTCFullYear(2000);

      expect(transaction.createdAt).toEqual(createdAt);
      expect(transaction.processedAt).toEqual(processedAt);
    });
  });

  describe('markProcessed', () => {
    it('processes a pending bet and keeps the observed balance and the time', () => {
      const transaction = createTransaction();

      transaction.markProcessed(processedOutcome());

      expect(transaction.status).toBe(WagerTransactionStatus.Processed);
      expect(transaction.observedBalance?.equals(brl('75.00'))).toBe(true);
      expect(transaction.processedAt).toEqual(processedAt);
      expect(transaction.referenceTransactionId).toBeUndefined();
      expect(transaction.failureCode).toBeUndefined();
    });

    it('records the internal id of the resolved reference', () => {
      const transaction = createTransaction({ kind: 'REFUND' });

      transaction.markProcessed(processedOutcome('transaction-bet'));

      expect(transaction.referenceTransactionId).toBe('transaction-bet');
    });

    it('processes a transaction that was waiting for its reference', () => {
      const transaction = createTransaction({ kind: 'REFUND' });

      transaction.markPendingReference();

      transaction.markProcessed(processedOutcome('transaction-bet'));

      expect(transaction.status).toBe(WagerTransactionStatus.Processed);
    });

    it.each(['WIN', 'LOSS'] as const)(
      'processes a %s without resolving its optional reference',
      (kind) => {
        const transaction = createTransaction({
          kind,
          referenceExternalTransactionId: undefined,
        });

        transaction.markProcessed(processedOutcome());

        expect(transaction.status).toBe(WagerTransactionStatus.Processed);
      },
    );

    it.each(['REFUND', 'ROLLBACK'] as const)(
      'refuses to process a %s without the resolved reference',
      (kind) => {
        const transaction = createTransaction({ kind });

        expect(() => transaction.markProcessed(processedOutcome())).toThrow(
          ReferenceRequiredError,
        );
        expect(transaction.status).toBe(WagerTransactionStatus.Pending);
      },
    );

    it('refuses a resolved reference for a transaction that never had one', () => {
      const transaction = createTransaction();

      expect(() =>
        transaction.markProcessed(processedOutcome('transaction-other')),
      ).toThrow(ReferenceNotAllowedError);
      expect(transaction.status).toBe(WagerTransactionStatus.Pending);
    });

    it('keeps its own copy of the processing date', () => {
      const transaction = createTransaction();
      const receivedDate = new Date(processedAt.getTime());

      transaction.markProcessed({
        referenceTransactionId: undefined,
        observedBalance: brl('75.00'),
        processedAt: receivedDate,
      });
      receivedDate.setUTCFullYear(2000);

      expect(transaction.processedAt).toEqual(processedAt);
    });
  });

  describe('markPendingReference', () => {
    it.each(['WIN', 'LOSS', 'REFUND', 'ROLLBACK'] as const)(
      'makes a pending %s wait for its reference',
      (kind) => {
        const transaction = createTransaction({ kind });

        transaction.markPendingReference();

        expect(transaction.status).toBe(
          WagerTransactionStatus.PendingReference,
        );
        expect(transaction.isTerminal()).toBe(false);
      },
    );

    it('refuses a transaction without a reference to wait for', () => {
      const transaction = createTransaction();

      expect(() => transaction.markPendingReference()).toThrow(
        ReferenceRequiredError,
      );
      expect(transaction.status).toBe(WagerTransactionStatus.Pending);
    });

    it('refuses to wait twice', () => {
      const transaction = createTransaction({ kind: 'REFUND' });

      transaction.markPendingReference();

      expect(() => transaction.markPendingReference()).toThrow(
        InvalidTransactionStateError,
      );
    });
  });

  describe('recordMissingReference', () => {
    const policy: ReferenceRetryPolicy = {
      maximumAttempts: 3,
      backoff: { initialDelay: 1_000, maximumDelay: 1_500 },
    };
    const attemptedAt = new Date('2026-11-28T12:01:00.000Z');

    function waitingRefund(): WagerTransaction {
      return transactionInStatus(WagerTransactionStatus.PendingReference, {
        kind: WagerTransactionKind.Refund,
      });
    }

    function attempt(reference?: WagerTransaction) {
      return {
        attemptedAt,
        reference,
        observedBalance: brl('80.00'),
        policy,
      };
    }

    it('counts the attempt and schedules the next one after the initial delay', () => {
      const transaction = waitingRefund();

      transaction.recordMissingReference(attempt());

      expect(transaction.status).toBe(WagerTransactionStatus.PendingReference);
      expect(transaction.referenceAttempts).toBe(1);
      expect(transaction.nextReferenceAttemptAt).toEqual(
        new Date('2026-11-28T12:01:01.000Z'),
      );
    });

    it('doubles the delay up to the maximum', () => {
      const transaction = waitingRefund();

      transaction.recordMissingReference(attempt());
      transaction.recordMissingReference(attempt());

      expect(transaction.referenceAttempts).toBe(2);
      expect(transaction.nextReferenceAttemptAt).toEqual(
        new Date('2026-11-28T12:01:01.500Z'),
      );
    });

    it('rejects with REFERENCE_NOT_FOUND on the last attempt when the reference never arrived', () => {
      const transaction = waitingRefund();

      for (let count = 0; count < policy.maximumAttempts; count += 1) {
        transaction.recordMissingReference(attempt());
      }

      expect(transaction.status).toBe(WagerTransactionStatus.Rejected);
      expect(transaction.failureCode).toBe(RejectionCode.ReferenceNotFound);
      expect(transaction.observedBalance?.equals(brl('80.00'))).toBe(true);
      expect(transaction.referenceAttempts).toBe(policy.maximumAttempts);
      expect(transaction.nextReferenceAttemptAt).toBeUndefined();
    });

    it('rejects with REFERENCE_NOT_PROCESSED on the last attempt when the reference never finished', () => {
      const transaction = waitingRefund();
      const unfinishedReference = transactionInStatus(
        WagerTransactionStatus.PendingReference,
        { kind: WagerTransactionKind.Bet },
      );

      for (let count = 0; count < policy.maximumAttempts; count += 1) {
        transaction.recordMissingReference(attempt(unfinishedReference));
      }

      expect(transaction.failureCode).toBe(RejectionCode.ReferenceNotProcessed);
    });

    it.each([
      WagerTransactionStatus.Pending,
      WagerTransactionStatus.Processed,
      WagerTransactionStatus.Rejected,
      WagerTransactionStatus.Failed,
    ])('refuses a transaction that is %s', (status) => {
      const transaction = transactionInStatus(status, {
        kind: WagerTransactionKind.Refund,
      });

      expect(() => transaction.recordMissingReference(attempt())).toThrow(
        NotWaitingForReferenceError,
      );
      expect(transaction.referenceAttempts).toBe(0);
    });

    it('drops the scheduled attempt once the transaction finishes', () => {
      const transaction = waitingRefund();

      transaction.recordMissingReference(attempt());
      transaction.markProcessed({
        referenceTransactionId: 'transaction-bet',
        observedBalance: brl('125.00'),
        processedAt,
      });

      expect(transaction.referenceAttempts).toBe(1);
      expect(transaction.nextReferenceAttemptAt).toBeUndefined();
    });

    it('returns a copy of the next attempt date', () => {
      const transaction = waitingRefund();

      transaction.recordMissingReference(attempt());

      const nextAttempt = transaction.nextReferenceAttemptAt;

      nextAttempt?.setFullYear(2000);

      expect(transaction.nextReferenceAttemptAt).toEqual(
        new Date('2026-11-28T12:01:01.000Z'),
      );
    });
  });

  describe('reject', () => {
    it('rejects with a business code and the balance observed at that moment', () => {
      const transaction = createTransaction();

      transaction.reject(RejectionCode.InsufficientFunds, brl('20.00'));

      expect(transaction.status).toBe(WagerTransactionStatus.Rejected);
      expect(transaction.failureCode).toBe('INSUFFICIENT_FUNDS');
      expect(transaction.observedBalance?.equals(brl('20.00'))).toBe(true);
      expect(transaction.processedAt).toBeUndefined();
    });

    it('rejects without an observed balance when there is none', () => {
      const transaction = createTransaction({ kind: 'REFUND' });

      transaction.markPendingReference();

      transaction.reject(RejectionCode.ReferenceNotFound);

      expect(transaction.status).toBe(WagerTransactionStatus.Rejected);
      expect(transaction.failureCode).toBe('REFERENCE_NOT_FOUND');
      expect(transaction.observedBalance).toBeUndefined();
    });
  });

  describe('fail', () => {
    it('fails with an infrastructure code', () => {
      const transaction = createTransaction();

      transaction.fail(InfrastructureFailureCode.ProcessingFailed);

      expect(transaction.status).toBe(WagerTransactionStatus.Failed);
      expect(transaction.failureCode).toBe('PROCESSING_FAILED');
    });

    it('fails a transaction that was waiting for its reference', () => {
      const transaction = createTransaction({ kind: 'REFUND' });

      transaction.markPendingReference();

      transaction.fail(InfrastructureFailureCode.ProcessingFailed);

      expect(transaction.status).toBe(WagerTransactionStatus.Failed);
    });
  });

  describe('terminal statuses', () => {
    const transitions: readonly [
      string,
      (transaction: WagerTransaction) => void,
    ][] = [
      [
        'mark it processed',
        (transaction) => transaction.markProcessed(processedOutcome('bet')),
      ],
      [
        'make it wait for a reference',
        (transaction) => transaction.markPendingReference(),
      ],
      [
        'reject it',
        (transaction) => transaction.reject(RejectionCode.AmountMismatch),
      ],
      [
        'fail it',
        (transaction) =>
          transaction.fail(InfrastructureFailureCode.ProcessingFailed),
      ],
    ];

    const terminalStatuses: readonly Status[] = [
      WagerTransactionStatus.Processed,
      WagerTransactionStatus.Rejected,
      WagerTransactionStatus.Failed,
    ];

    for (const status of terminalStatuses) {
      it.each(transitions)(
        `refuses to %s once it is ${status}`,
        (_description, transition) => {
          const transaction = transactionInStatus(status, { kind: 'REFUND' });

          const error = captureError(() => transition(transaction));

          expect(error).toBeInstanceOf(InvalidTransactionStateError);
          expect((error as InvalidTransactionStateError).currentStatus).toBe(
            status,
          );
          expect(transaction.status).toBe(status);
        },
      );
    }

    it('keeps the failure code and the observed balance when a terminal change is refused', () => {
      const transaction = createTransaction();

      transaction.reject(RejectionCode.InsufficientFunds, brl('20.00'));

      expect(() =>
        transaction.fail(InfrastructureFailureCode.ProcessingFailed),
      ).toThrow(InvalidTransactionStateError);

      expect(transaction.failureCode).toBe('INSUFFICIENT_FUNDS');
      expect(transaction.observedBalance?.equals(brl('20.00'))).toBe(true);
    });

    it('names the transaction and both statuses in the error', () => {
      const transaction = transactionInStatus(WagerTransactionStatus.Processed);

      const error = captureError(() =>
        transaction.reject(RejectionCode.InsufficientFunds),
      ) as InvalidTransactionStateError;

      expect(error.transactionId).toBe('stored-transaction-bet');
      expect(error.currentStatus).toBe('PROCESSED');
      expect(error.requestedStatus).toBe('REJECTED');
    });
  });

  describe('isTerminal', () => {
    it.each([
      ['PENDING', false],
      ['PENDING_REFERENCE', false],
      ['PROCESSED', true],
      ['REJECTED', true],
      ['FAILED', true],
    ] as const)('says whether %s is terminal', (status, expectedTerminal) => {
      expect(transactionInStatus(status).isTerminal()).toBe(expectedTerminal);
    });
  });

  describe('affectsBalance', () => {
    it.each([
      ['BET', true],
      ['WIN', true],
      ['LOSS', false],
      ['REFUND', true],
      ['ROLLBACK', true],
    ] as const)('says whether a %s moves the balance', (kind, expected) => {
      expect(createTransaction({ kind }).affectsBalance()).toBe(expected);
    });
  });

  describe('requiresReference', () => {
    it.each([
      ['BET', false],
      ['WIN', false],
      ['LOSS', false],
      ['REFUND', true],
      ['ROLLBACK', true],
    ] as const)('says whether a %s requires a reference', (kind, expected) => {
      expect(createTransaction({ kind }).requiresReference()).toBe(expected);
    });
  });

  describe('isReversal', () => {
    it.each([
      ['BET', false],
      ['WIN', false],
      ['LOSS', false],
      ['REFUND', true],
      ['ROLLBACK', true],
    ] as const)('says whether a %s is a reversal', (kind, expected) => {
      expect(createTransaction({ kind }).isReversal()).toBe(expected);
    });
  });

  describe('matchesPayload', () => {
    it('matches the same payload hash', () => {
      expect(createTransaction().matchesPayload('payload-hash')).toBe(true);
    });

    it('does not match a different payload hash', () => {
      expect(createTransaction().matchesPayload('another-hash')).toBe(false);
    });
  });

  describe('ledgerDirectionFor', () => {
    it.each([
      ['BET', LedgerDirection.Debit],
      ['WIN', LedgerDirection.Credit],
      ['REFUND', LedgerDirection.Credit],
    ] as const)('moves a %s in a fixed direction', (kind, expected) => {
      expect(createTransaction({ kind }).ledgerDirectionFor()).toBe(expected);
    });

    it('refuses a loss, which has no ledger entry', () => {
      const error = captureError(() =>
        createTransaction({ kind: 'LOSS' }).ledgerDirectionFor(),
      );

      expect(error).toBeInstanceOf(NoLedgerEffectError);
      expect((error as NoLedgerEffectError).kind).toBe('LOSS');
    });

    it.each([
      ['BET', LedgerDirection.Credit],
      ['WIN', LedgerDirection.Debit],
      ['REFUND', LedgerDirection.Debit],
    ] as const)(
      'moves a rollback of a %s in the opposite direction',
      (referenceKind, expected) => {
        const rollback = createTransaction({ kind: 'ROLLBACK' });
        const reference = transactionInStatus('PROCESSED', {
          kind: referenceKind,
        });

        expect(rollback.ledgerDirectionFor(reference)).toBe(expected);
      },
    );

    it('refuses a rollback without its reference', () => {
      expect(() =>
        createTransaction({ kind: 'ROLLBACK' }).ledgerDirectionFor(),
      ).toThrow(ReferenceRequiredError);
    });
  });

  describe('evaluateReference', () => {
    it('accepts a processed bet of the same round as the reference of a refund', () => {
      expect(
        createTransaction({ kind: 'REFUND' }).evaluateReference(processedBet()),
      ).toEqual({ outcome: ReferenceOutcome.Accepted });
    });

    it.each(['BET', 'WIN', 'REFUND'] as const)(
      'accepts a processed %s as the reference of a rollback',
      (referenceKind) => {
        const reference = transactionInStatus('PROCESSED', {
          kind: referenceKind,
        });

        expect(
          createTransaction({ kind: 'ROLLBACK' }).evaluateReference(reference),
        ).toEqual({ outcome: ReferenceOutcome.Accepted });
      },
    );

    it.each(['WIN', 'LOSS'] as const)(
      'accepts a bet with a different amount as the reference of a %s',
      (kind) => {
        expect(
          createTransaction({ kind, money: brl('50.00') }).evaluateReference(
            processedBet(),
          ),
        ).toEqual({ outcome: ReferenceOutcome.Accepted });
      },
    );

    it.each([
      ['REFUND', 'WIN'],
      ['REFUND', 'REFUND'],
      ['REFUND', 'ROLLBACK'],
      ['REFUND', 'LOSS'],
      ['ROLLBACK', 'ROLLBACK'],
      ['ROLLBACK', 'LOSS'],
      ['ROLLBACK', 'OPENING'],
      ['WIN', 'WIN'],
      ['LOSS', 'REFUND'],
    ] as const)('rejects a %s that references a %s', (kind, referenceKind) => {
      const reference = transactionInStatus('PROCESSED', {
        kind: referenceKind,
      });

      expect(createTransaction({ kind }).evaluateReference(reference)).toEqual({
        outcome: ReferenceOutcome.Rejected,
        rejectionCode: RejectionCode.InvalidReferenceKind,
      });
    });

    it.each([
      ['provider', { providerId: 'provider-b' }],
      ['player', { playerId: 'player-2' }],
      ['wallet', { walletId: 'wallet-2' }],
      ['round', { roundId: 'round-2' }],
    ])(
      'rejects a reference that belongs to another %s',
      (_description, overrides) => {
        expect(
          createTransaction({ kind: 'REFUND' }).evaluateReference(
            processedBet(overrides),
          ),
        ).toEqual({
          outcome: ReferenceOutcome.Rejected,
          rejectionCode: RejectionCode.ReferenceMismatch,
        });
      },
    );

    it('rejects a transaction that references itself', () => {
      const rollback = transactionInStatus('PROCESSED', { kind: 'ROLLBACK' });

      expect(rollback.evaluateReference(rollback)).toEqual({
        outcome: ReferenceOutcome.Rejected,
        rejectionCode: RejectionCode.ReferenceMismatch,
      });
    });

    it('checks the owner before the kind of the reference', () => {
      const reference = transactionInStatus('PROCESSED', {
        kind: 'WIN',
        playerId: 'player-2',
      });

      expect(
        createTransaction({ kind: 'REFUND' }).evaluateReference(reference),
      ).toEqual({
        outcome: ReferenceOutcome.Rejected,
        rejectionCode: RejectionCode.ReferenceMismatch,
      });
    });

    it('rejects a reference in another currency', () => {
      expect(
        createTransaction({
          kind: 'REFUND',
          money: usd('25.00'),
        }).evaluateReference(processedBet()),
      ).toEqual({
        outcome: ReferenceOutcome.Rejected,
        rejectionCode: RejectionCode.CurrencyMismatch,
      });
    });

    it.each(['REFUND', 'ROLLBACK'] as const)(
      'rejects a %s whose amount differs from the reference',
      (kind) => {
        expect(
          createTransaction({ kind, money: brl('25.01') }).evaluateReference(
            processedBet(),
          ),
        ).toEqual({
          outcome: ReferenceOutcome.Rejected,
          rejectionCode: RejectionCode.AmountMismatch,
        });
      },
    );

    it.each(['REJECTED', 'FAILED'] as const)(
      'rejects a reference that ended as %s',
      (status) => {
        const reference = transactionInStatus(status, { kind: 'BET' });

        expect(
          createTransaction({ kind: 'REFUND' }).evaluateReference(reference),
        ).toEqual({
          outcome: ReferenceOutcome.Rejected,
          rejectionCode: RejectionCode.ReferenceNotProcessed,
        });
      },
    );

    it.each(['PENDING', 'PENDING_REFERENCE'] as const)(
      'waits for a reference that is still %s',
      (status) => {
        const reference = transactionInStatus(status, { kind: 'REFUND' });

        expect(
          createTransaction({ kind: 'ROLLBACK' }).evaluateReference(reference),
        ).toEqual({ outcome: ReferenceOutcome.Waiting });
      },
    );
  });
});
