import type { LoggerService } from '@nestjs/common';
import { sha256Of } from '../../../../core/application/hashing/sha256-of.js';
import { exponentialBackoffDelay } from '../../../../core/domain/retry/exponential-backoff.js';
import { canonicalJsonOf } from '../../../../core/domain/serialization/canonical-json.js';
import { errorCodeOf } from '../../../../core/errors/error-code-of.js';
import { moneyFromRequest } from '../../../../core/presentation/http/money/money.schema.js';
import {
  type QueueDecision,
  QueueDecisionKind,
  QueueMessageHandler,
  type ReceivedQueueMessage,
} from '../../../../core/presentation/queue/queue-message-handler.js';
import type { RecordWagerTransactionFailureUseCase } from '../../application/use-cases/record-wager-transaction-failure.use-case.js';
import type {
  SubmitWagerTransactionCommand,
  SubmitWagerTransactionUseCase,
} from '../../application/use-cases/submit-wager-transaction.use-case.js';
import { InfrastructureFailureCode } from '../../domain/failure-code.js';
import {
  invalidMessageCode,
  parseWagerTransactionRequested,
} from './wager-transaction-requested.message.js';

export const wagerTransactionsConsumerName = 'wager-transactions-consumer';
export const maximumRetryDelaySeconds = 300;

const unexpectedErrorReason = 'UNEXPECTED_ERROR';

export const permanentFailureCodes: ReadonlySet<string> = new Set([
  invalidMessageCode,
  'INVALID_AMOUNT',
  'INVALID_CURRENCY',
  'KIND_NOT_SUBMITTABLE',
  'RESERVED_PROVIDER',
  'INVALID_TRANSACTION_AMOUNT',
  'REFERENCE_REQUIRED',
  'REFERENCE_NOT_ALLOWED',
  'AUTH_PROVIDER_MISMATCH',
  'WALLET_NOT_FOUND',
  'IDEMPOTENCY_KEY_CONFLICT',
  'EXTERNAL_TRANSACTION_CONFLICT',
  'INBOX_MESSAGE_CONFLICT',
  'AMOUNT_OUT_OF_RANGE',
]);

export interface WagerTransactionConsumerSettings {
  readonly maximumReceiveCount: number;
  readonly retryBaseDelaySeconds: number;
}

export class WagerTransactionConsumer extends QueueMessageHandler {
  constructor(
    private readonly submitWagerTransaction: SubmitWagerTransactionUseCase,
    private readonly recordFailure: RecordWagerTransactionFailureUseCase,
    private readonly settings: WagerTransactionConsumerSettings,
    private readonly logger: LoggerService,
  ) {
    super();
  }

  async handle(message: ReceivedQueueMessage): Promise<QueueDecision> {
    let command: SubmitWagerTransactionCommand;

    try {
      command = WagerTransactionConsumer.commandOf(message);
    } catch (error) {
      return this.deadLetter(message, errorCodeOf(error) ?? invalidMessageCode);
    }

    try {
      await this.submitWagerTransaction.execute(command);

      return { kind: QueueDecisionKind.Acknowledge };
    } catch (error) {
      const code = errorCodeOf(error);

      const isPermanentFailure =
        code !== undefined && permanentFailureCodes.has(code);

      if (isPermanentFailure) {
        return this.deadLetter(message, code);
      }

      if (message.receiveCount >= this.settings.maximumReceiveCount) {
        await this.recordFailureSafely(command);

        return this.deadLetter(
          message,
          code ?? InfrastructureFailureCode.ProcessingFailed,
        );
      }

      const reason = code ?? unexpectedErrorReason;

      this.logger.warn(
        `Message ${message.queueMessageId} failed with ${reason} and will be retried`,
        WagerTransactionConsumer.name,
      );

      return {
        kind: QueueDecisionKind.Retry,
        delaySeconds: this.retryDelaySecondsFor(message.receiveCount),
        reason,
      };
    }
  }

  retryDelaySecondsFor(receiveCount: number): number {
    return exponentialBackoffDelay(
      {
        initialDelay: this.settings.retryBaseDelaySeconds,
        maximumDelay: maximumRetryDelaySeconds,
      },
      receiveCount,
    );
  }

  private deadLetter(
    message: ReceivedQueueMessage,
    reason: string,
  ): QueueDecision {
    this.logger.warn(
      `Message ${message.queueMessageId} goes to the dead letter queue: ${reason}`,
      WagerTransactionConsumer.name,
    );

    return { kind: QueueDecisionKind.DeadLetter, reason };
  }

  private async recordFailureSafely(
    command: SubmitWagerTransactionCommand,
  ): Promise<void> {
    try {
      await this.recordFailure.execute(command);
    } catch (error) {
      this.logger.error(
        `Could not record the failure of ${command.externalTransactionId}: ${errorCodeOf(error) ?? unexpectedErrorReason}`,
        WagerTransactionConsumer.name,
      );
    }
  }

  private static commandOf(
    message: ReceivedQueueMessage,
  ): SubmitWagerTransactionCommand {
    const requestedMessage = parseWagerTransactionRequested(message.body);
    const { messageId, data } = requestedMessage;
    const money = moneyFromRequest(data.money);

    const canonicalMessage = canonicalJsonOf({
      ...requestedMessage,
      data: { ...data, money: money.toJSON() },
    });
    const payloadHash = sha256Of(canonicalMessage);

    return {
      ...data,
      money,
      referenceExternalTransactionId: data.referenceExternalTransactionId,
      authenticatedProviderId: undefined,
      correlationId: messageId,
      causationId: messageId,
      delivery: {
        consumerName: wagerTransactionsConsumerName,
        messageId,
        payloadHash,
      },
    };
  }
}
