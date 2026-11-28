import { InboxMessageConflictError } from '../../../../../integration/application/errors/inbox-message-conflict.error.js';
import type { EventOrigin } from '../../../../../integration/application/event-context-factory.js';
import {
  completeDelivery,
  type QueueDelivery,
  receiveDelivery,
} from '../../../../../integration/application/queue-delivery.js';
import type { InboxMessage } from '../../../../../integration/domain/inbox/inbox-message.js';
import { assertActsForOwnProvider } from '../../../../../shared/application/assert-acts-for-own-provider.js';
import { TemporarilyUnavailableError } from '../../../../../shared/application/errors/temporarily-unavailable.error.js';
import type { ClockPort } from '../../../../../shared/application/ports/clock.port.js';
import type { IdentifierGeneratorPort } from '../../../../../shared/application/ports/identifier-generator.port.js';
import {
  DuplicateKind,
  LockConflictCode,
  SubmissionChannel,
  type TelemetryPort,
} from '../../../../../shared/application/ports/telemetry.port.js';
import type { Money } from '../../../../../shared/domain/money/money.js';
import { ConcurrentWalletUpdateError } from '../../../../wallet/application/errors/concurrent-wallet-update.error.js';
import { WalletNotFoundError } from '../../../../wallet/application/errors/wallet-not-found.error.js';
import type { WagerTransaction } from '../../../domain/entities/wager-transaction.js';
import type { FailureCode } from '../../../domain/value-objects/failure-code.js';
import type { WagerTransactionKind } from '../../../domain/value-objects/wager-transaction-kind.js';
import type { WagerTransactionStatus } from '../../../domain/value-objects/wager-transaction-status.js';
import { IdempotencyKeyConflictError } from '../../errors/idempotency-key-conflict.error.js';
import type {
  WageringRepositories,
  WageringUnitOfWorkPort,
} from '../../ports/wagering-unit-of-work.port.js';
import type { WagerTransactionProcessor } from '../../services/wager-transaction-processor.js';
import { wagerTransactionFromCommand } from '../../wager-transaction-from-command.js';

export interface SubmitWagerTransactionCommand extends EventOrigin {
  readonly idempotencyKey: string;
  readonly providerId: string;
  readonly externalTransactionId: string;
  readonly playerId: string;
  readonly walletId: string;
  readonly roundId: string;
  readonly gameId: string;
  readonly kind: WagerTransactionKind;
  readonly money: Money;
  readonly referenceExternalTransactionId: string | undefined;
  readonly authenticatedProviderId: string | undefined;
  readonly delivery?: QueueDelivery;
}

export interface SubmitWagerTransactionResult {
  readonly transactionId: string;
  readonly status: WagerTransactionStatus;
  readonly balance: Money | undefined;
  readonly failureCode: FailureCode | undefined;
  readonly idempotentReplay: boolean;
}

interface SubmissionOutcome {
  readonly result: SubmitWagerTransactionResult;
  readonly duplicate: DuplicateKind | undefined;
}

function lockConflictCodeOf(error: unknown): LockConflictCode | undefined {
  if (error instanceof ConcurrentWalletUpdateError) {
    return LockConflictCode.ConcurrentWalletUpdate;
  }

  const isDatabaseLockConflict =
    error instanceof TemporarilyUnavailableError && error.isLockConflict();

  return isDatabaseLockConflict ? LockConflictCode.DatabaseLock : undefined;
}

function resultOf(
  transaction: WagerTransaction,
  idempotentReplay: boolean,
): SubmitWagerTransactionResult {
  return {
    transactionId: transaction.id,
    status: transaction.status,
    balance: transaction.observedBalance,
    failureCode: transaction.failureCode,
    idempotentReplay,
  };
}

function firstResultOf(
  transaction: WagerTransaction,
): SubmitWagerTransactionResult {
  return resultOf(transaction, false);
}

function replayResultOf(
  transaction: WagerTransaction,
): SubmitWagerTransactionResult {
  return resultOf(transaction, true);
}

export class SubmitWagerTransactionUseCase {
  constructor(
    private readonly unitOfWork: WageringUnitOfWorkPort,
    private readonly processor: WagerTransactionProcessor,
    private readonly clock: ClockPort,
    private readonly identifiers: IdentifierGeneratorPort,
    private readonly telemetry: TelemetryPort,
  ) {}

  async execute(
    command: SubmitWagerTransactionCommand,
  ): Promise<SubmitWagerTransactionResult> {
    assertActsForOwnProvider(
      command.authenticatedProviderId,
      command.providerId,
    );

    const submittedAt = this.clock.now();
    const candidate = wagerTransactionFromCommand(
      command,
      this.identifiers.generate(),
      submittedAt,
    );

    try {
      const outcome = await this.unitOfWork.run(async (repositories) => {
        const reception = await receiveDelivery(
          command.delivery,
          submittedAt,
          repositories.inbox,
        );

        if (reception.isRedelivery) {
          return this.redelivery(
            candidate,
            reception.inboxMessage,
            repositories,
          );
        }

        const submission = await this.submit(candidate, command, repositories);

        await completeDelivery(
          reception.inboxMessage,
          this.clock.now(),
          repositories.inbox,
        );

        return submission;
      });

      this.recordSubmission(candidate, command, outcome, submittedAt);

      return outcome.result;
    } catch (error) {
      this.recordLockConflict(error);

      throw error;
    }
  }

  private recordSubmission(
    candidate: WagerTransaction,
    command: SubmitWagerTransactionCommand,
    outcome: SubmissionOutcome,
    submittedAt: Date,
  ): void {
    const channel =
      command.delivery === undefined
        ? SubmissionChannel.Http
        : SubmissionChannel.Queue;
    const durationMilliseconds =
      this.clock.now().getTime() - submittedAt.getTime();

    this.telemetry.transactionSubmitted({
      transactionId: outcome.result.transactionId,
      walletId: candidate.walletId,
      providerId: candidate.providerId,
      kind: candidate.kind,
      status: outcome.result.status,
      failureCode: outcome.result.failureCode,
      channel,
      duplicate: outcome.duplicate,
      durationMilliseconds,
    });
  }

  private recordLockConflict(error: unknown): void {
    const lockConflictCode = lockConflictCodeOf(error);

    if (lockConflictCode !== undefined) {
      this.telemetry.lockConflict(lockConflictCode);
    }
  }

  private async submit(
    candidate: WagerTransaction,
    origin: EventOrigin,
    repositories: WageringRepositories,
  ): Promise<SubmissionOutcome> {
    const wallet = await repositories.wallets.findForUpdate(candidate.walletId);

    if (wallet === undefined) {
      await this.assertIdempotencyKeyIsFree(candidate, repositories);

      throw new WalletNotFoundError(candidate.walletId);
    }

    const wasClaimed = await repositories.wagerTransactions.claim(candidate);

    if (!wasClaimed) {
      return {
        result: await this.replay(candidate, repositories),
        duplicate: DuplicateKind.IdempotentReplay,
      };
    }

    await this.processor.process(candidate, wallet, repositories, {
      correlationId: origin.correlationId,
      causationId: origin.causationId,
    });

    return { result: firstResultOf(candidate), duplicate: undefined };
  }

  private async redelivery(
    candidate: WagerTransaction,
    inboxMessage: InboxMessage,
    repositories: WageringRepositories,
  ): Promise<SubmissionOutcome> {
    const storedInboxMessage = await repositories.inbox.find(
      inboxMessage.consumerName,
      inboxMessage.messageId,
    );

    const isSameMessage =
      storedInboxMessage?.matchesPayload(inboxMessage.payloadHash) === true;

    if (!isSameMessage) {
      throw new InboxMessageConflictError(
        inboxMessage.consumerName,
        inboxMessage.messageId,
      );
    }

    return {
      result: await this.replay(candidate, repositories),
      duplicate: DuplicateKind.InboxRedelivery,
    };
  }

  private async assertIdempotencyKeyIsFree(
    candidate: WagerTransaction,
    repositories: WageringRepositories,
  ): Promise<void> {
    const existing = await this.transactionWithSameKey(candidate, repositories);

    if (existing !== undefined) {
      throw SubmitWagerTransactionUseCase.keyConflictOf(candidate);
    }
  }

  private async replay(
    candidate: WagerTransaction,
    repositories: WageringRepositories,
  ): Promise<SubmitWagerTransactionResult> {
    const existing = await this.transactionWithSameKey(candidate, repositories);

    const isSamePayload =
      existing !== undefined && existing.matchesPayload(candidate.payloadHash);

    if (!isSamePayload) {
      throw SubmitWagerTransactionUseCase.keyConflictOf(candidate);
    }

    return replayResultOf(existing);
  }

  private async transactionWithSameKey(
    candidate: WagerTransaction,
    repositories: WageringRepositories,
  ): Promise<WagerTransaction | undefined> {
    return repositories.wagerTransactions.findByIdempotencyKey(
      candidate.providerId,
      candidate.idempotencyKey,
    );
  }

  private static keyConflictOf(
    candidate: WagerTransaction,
  ): IdempotencyKeyConflictError {
    return new IdempotencyKeyConflictError(
      candidate.providerId,
      candidate.idempotencyKey,
    );
  }
}
