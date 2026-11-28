import {
  type EventOrigin,
  eventContextFactory,
} from '../../../../../integration/application/event-context-factory.js';
import { OutboxMessage } from '../../../../../integration/domain/outbox/outbox-message.js';
import type { ClockPort } from '../../../../../shared/application/ports/clock.port.js';
import type { IdentifierGeneratorPort } from '../../../../../shared/application/ports/identifier-generator.port.js';
import {
  RetrySource,
  type TelemetryPort,
} from '../../../../../shared/application/ports/telemetry.port.js';
import { MoneyAmountOutOfRangeError } from '../../../../../shared/domain/money/errors/money-amount-out-of-range.error.js';
import type { Wallet } from '../../../../wallet/domain/entities/wallet.js';
import type { WagerTransaction } from '../../../domain/entities/wager-transaction.js';
import { WagerTransactionRejected } from '../../../domain/events/wager-transaction-rejected.event.js';
import type { ReferenceRetryPolicy } from '../../../domain/services/reference-retry-policy.js';
import { RejectionCode } from '../../../domain/value-objects/failure-code.js';
import { WagerTransactionStatus } from '../../../domain/value-objects/wager-transaction-status.js';
import type {
  ClaimedPendingReference,
  PendingReferenceStorePort,
} from '../../ports/pending-reference-store.port.js';
import type {
  WageringRepositories,
  WageringUnitOfWorkPort,
} from '../../ports/wagering-unit-of-work.port.js';
import type { WagerTransactionProcessor } from '../../services/wager-transaction-processor.js';

export interface PendingReferenceRetrySettings {
  readonly batchSize: number;
  readonly leaseMilliseconds: number;
  readonly policy: ReferenceRetryPolicy;
}

export const PendingReferenceRetryOutcome = {
  Processed: 'PROCESSED',
  Rejected: 'REJECTED',
  StillWaiting: 'STILL_WAITING',
  AlreadyFinished: 'ALREADY_FINISHED',
} as const;

export type PendingReferenceRetryOutcome =
  (typeof PendingReferenceRetryOutcome)[keyof typeof PendingReferenceRetryOutcome];

export interface PendingReferenceRetryResult {
  readonly claimed: number;
  readonly processed: number;
  readonly rejected: number;
  readonly stillWaiting: number;
  readonly alreadyFinished: number;
  readonly failed: number;
  readonly failureReasons: readonly string[];
}

const nothingToRetry: PendingReferenceRetryResult = {
  claimed: 0,
  processed: 0,
  rejected: 0,
  stillWaiting: 0,
  alreadyFinished: 0,
  failed: 0,
  failureReasons: [],
};

const outcomeOfFinishedStatus: Readonly<
  Partial<Record<WagerTransactionStatus, PendingReferenceRetryOutcome>>
> = {
  [WagerTransactionStatus.Processed]: PendingReferenceRetryOutcome.Processed,
  [WagerTransactionStatus.Rejected]: PendingReferenceRetryOutcome.Rejected,
};

function originOf(transaction: WagerTransaction): EventOrigin {
  return { correlationId: transaction.id, causationId: transaction.id };
}

async function referenceOf(
  transaction: WagerTransaction,
  repositories: WageringRepositories,
): Promise<WagerTransaction | undefined> {
  const referenceExternalTransactionId =
    transaction.referenceExternalTransactionId;

  if (referenceExternalTransactionId === undefined) {
    return undefined;
  }

  return repositories.wagerTransactions.findByExternalTransactionId(
    transaction.providerId,
    referenceExternalTransactionId,
  );
}

function countOf(
  outcomes: readonly PendingReferenceRetryOutcome[],
  wanted: PendingReferenceRetryOutcome,
): number {
  return outcomes.filter((outcome) => outcome === wanted).length;
}

export class RetryPendingReferencesUseCase {
  constructor(
    private readonly store: PendingReferenceStorePort,
    private readonly unitOfWork: WageringUnitOfWorkPort,
    private readonly processor: WagerTransactionProcessor,
    private readonly clock: ClockPort,
    private readonly identifiers: IdentifierGeneratorPort,
    private readonly settings: PendingReferenceRetrySettings,
    private readonly telemetry: TelemetryPort,
  ) {}

  async execute(): Promise<PendingReferenceRetryResult> {
    const claimedAt = this.clock.now();
    const leaseUntil = new Date(
      claimedAt.getTime() + this.settings.leaseMilliseconds,
    );

    const claims = await this.store.claimDue({
      dueAt: claimedAt,
      leaseUntil,
      limit: this.settings.batchSize,
    });

    if (claims.length === 0) {
      return nothingToRetry;
    }

    const outcomes: PendingReferenceRetryOutcome[] = [];
    const failureReasons: string[] = [];

    for (const claim of claims) {
      try {
        outcomes.push(await this.retry(claim));
      } catch (error) {
        failureReasons.push(String(error));
      }
    }

    const stillWaiting = countOf(
      outcomes,
      PendingReferenceRetryOutcome.StillWaiting,
    );

    if (stillWaiting > 0) {
      this.telemetry.retryScheduled(RetrySource.PendingReference, stillWaiting);
    }

    return {
      claimed: claims.length,
      processed: countOf(outcomes, PendingReferenceRetryOutcome.Processed),
      rejected: countOf(outcomes, PendingReferenceRetryOutcome.Rejected),
      stillWaiting,
      alreadyFinished: countOf(
        outcomes,
        PendingReferenceRetryOutcome.AlreadyFinished,
      ),
      failed: failureReasons.length,
      failureReasons,
    };
  }

  private retry(
    claim: ClaimedPendingReference,
  ): Promise<PendingReferenceRetryOutcome> {
    return this.unitOfWork.run(async (repositories) => {
      const wallet = await repositories.wallets.findForUpdate(claim.walletId);
      const transaction = await repositories.wagerTransactions.findById(
        claim.transactionId,
      );

      const isStillWaiting =
        wallet !== undefined &&
        transaction?.status === WagerTransactionStatus.PendingReference;

      if (!isStillWaiting) {
        return PendingReferenceRetryOutcome.AlreadyFinished;
      }

      try {
        await this.processor.process(
          transaction,
          wallet,
          repositories,
          originOf(transaction),
        );
      } catch (error) {
        if (!(error instanceof MoneyAmountOutOfRangeError)) {
          throw error;
        }

        return this.rejectOutOfRange(transaction, wallet, repositories);
      }

      const finishedOutcome = outcomeOfFinishedStatus[transaction.status];

      if (finishedOutcome !== undefined) {
        return finishedOutcome;
      }

      return this.recordMissingReference(transaction, wallet, repositories);
    });
  }

  private async recordMissingReference(
    transaction: WagerTransaction,
    wallet: Wallet,
    repositories: WageringRepositories,
  ): Promise<PendingReferenceRetryOutcome> {
    const attemptedAt = this.clock.now();
    const reference = await referenceOf(transaction, repositories);

    transaction.recordMissingReference({
      attemptedAt,
      reference,
      observedBalance: wallet.balance,
      policy: this.settings.policy,
    });

    await repositories.wagerTransactions.update(transaction);

    if (transaction.status !== WagerTransactionStatus.Rejected) {
      return PendingReferenceRetryOutcome.StillWaiting;
    }

    await this.finishRejection(transaction, repositories, attemptedAt);

    return PendingReferenceRetryOutcome.Rejected;
  }

  private async rejectOutOfRange(
    transaction: WagerTransaction,
    wallet: Wallet,
    repositories: WageringRepositories,
  ): Promise<PendingReferenceRetryOutcome> {
    transaction.reject(RejectionCode.AmountOutOfRange, wallet.balance);

    await repositories.wagerTransactions.update(transaction);
    await this.finishRejection(transaction, repositories, this.clock.now());

    return PendingReferenceRetryOutcome.Rejected;
  }

  private async finishRejection(
    transaction: WagerTransaction,
    repositories: WageringRepositories,
    occurredAt: Date,
  ): Promise<void> {
    const nextEventContext = eventContextFactory(
      this.identifiers,
      originOf(transaction),
      occurredAt,
    );
    const rejected = WagerTransactionRejected.from(
      transaction,
      nextEventContext(),
    );

    await repositories.outbox.add([OutboxMessage.enqueue(rejected)]);
    await repositories.wagerTransactions.makeWaitingReferencesDue(transaction);
  }
}
