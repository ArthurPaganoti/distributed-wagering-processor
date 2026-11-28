import type { LoggerService } from '@nestjs/common';
import { moneyFromRequest } from '../../../../../shared/adapters/inbound/http/money/money.schema.js';
import {
  type QueueDecision,
  QueueDecisionKind,
  QueueMessageHandler,
  type ReceivedQueueMessage,
} from '../../../../../shared/adapters/inbound/messaging/queue-message-handler.js';
import { sha256Of } from '../../../../../shared/application/hashing/sha256-of.js';
import type { LogContextPort } from '../../../../../shared/application/ports/log-context.port.js';
import {
  RetrySource,
  type TelemetryPort,
} from '../../../../../shared/application/ports/telemetry.port.js';
import { exponentialBackoffDelay } from '../../../../../shared/domain/retry/exponential-backoff.js';
import { canonicalJsonOf } from '../../../../../shared/domain/serialization/canonical-json.js';
import { errorCodeOf } from '../../../../../shared/errors/error-code-of.js';
import type { RecordWagerTransactionFailureUseCase } from '../../../application/use-cases/record-wager-transaction-failure/record-wager-transaction-failure.use-case.js';
import type {
  SubmitWagerTransactionCommand,
  SubmitWagerTransactionUseCase,
} from '../../../application/use-cases/submit-wager-transaction/submit-wager-transaction.use-case.js';
import { InfrastructureFailureCode } from '../../../domain/value-objects/failure-code.js';
import {
  invalidMessageCode,
  parseWagerTransactionRequested,
} from './wager-transaction-requested.message.js';

export const wagerTransactionsConsumerName = 'wager-transactions-consumer';
export const maximumRetryDelaySeconds = 300;

const unexpectedErrorReason = 'UNEXPECTED_ERROR';
const singleRetry = 1;
const retryLogMessage = 'Queue message failed and will be retried';
const deadLetterLogMessage = 'Queue message moved to the dead letter queue';
const failureNotRecordedLogMessage =
  'Could not record the failure of the queue message';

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
    private readonly telemetry: TelemetryPort,
    private readonly logContext: LogContextPort,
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

    const contextFields = {
      messageId: command.delivery?.messageId,
      correlationId: command.correlationId,
      providerId: command.providerId,
      walletId: command.walletId,
    };

    return this.logContext.run(contextFields, () =>
      this.submit(message, command),
    );
  }

  private async submit(
    message: ReceivedQueueMessage,
    command: SubmitWagerTransactionCommand,
  ): Promise<QueueDecision> {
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

      this.telemetry.retryScheduled(RetrySource.Queue, singleRetry);
      this.logger.warn(
        {
          message: retryLogMessage,
          queueMessageId: message.queueMessageId,
          reason,
          count: message.receiveCount,
        },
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
    this.telemetry.deadLettered(reason);
    this.logger.warn(
      {
        message: deadLetterLogMessage,
        queueMessageId: message.queueMessageId,
        reason,
      },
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
        {
          message: failureNotRecordedLogMessage,
          reason: errorCodeOf(error) ?? unexpectedErrorReason,
        },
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
