import { z } from 'zod';
import type { WagerTransactionConsumerSettings } from '../../../src/modules/wagering/presentation/queue/wager-transaction-consumer.js';
import {
  configurationOrThrow,
  type Environment,
  type EnvironmentParseResult,
  mapEnvironment,
  requiredText,
} from '../environment/environment-validation.js';

const fifoQueueName = requiredText.endsWith('.fifo');

const maximumReceiveCountLimit = 1_000;
const defaultMaximumReceiveCount = 5;
const maximumRetryBaseDelaySeconds = 900;
const defaultRetryBaseDelaySeconds = 1;
const longestSqsWaitTimeSeconds = 20;
const longestOutboxLeaseSeconds = 3_600;
const defaultOutboxLeaseSeconds = 30;
const shortestOutboxPollIntervalMilliseconds = 10;
const longestOutboxPollIntervalMilliseconds = 60_000;
const defaultOutboxPollIntervalMilliseconds = 500;

const boundedWholeNumber = (
  minimum: number,
  maximum: number,
  fallback: number,
) => z.coerce.number().int().min(minimum).max(maximum).default(fallback);

const awsEnvironmentSchema = z.object({
  AWS_REGION: requiredText,
  AWS_ENDPOINT_URL: z.url().optional(),
  AWS_ACCESS_KEY_ID: requiredText,
  AWS_SECRET_ACCESS_KEY: requiredText,
  WAGER_TRANSACTIONS_QUEUE: fifoQueueName,
  WAGER_TRANSACTIONS_DEAD_LETTER_QUEUE: fifoQueueName,
  WAGERING_EVENTS_QUEUE: fifoQueueName,
  SQS_MAXIMUM_RECEIVE_COUNT: boundedWholeNumber(
    1,
    maximumReceiveCountLimit,
    defaultMaximumReceiveCount,
  ),
  SQS_RETRY_BASE_DELAY_SECONDS: boundedWholeNumber(
    0,
    maximumRetryBaseDelaySeconds,
    defaultRetryBaseDelaySeconds,
  ),
  SQS_WAIT_TIME_SECONDS: boundedWholeNumber(
    0,
    longestSqsWaitTimeSeconds,
    longestSqsWaitTimeSeconds,
  ),
  OUTBOX_LEASE_SECONDS: boundedWholeNumber(
    1,
    longestOutboxLeaseSeconds,
    defaultOutboxLeaseSeconds,
  ),
  OUTBOX_POLL_INTERVAL_MILLISECONDS: boundedWholeNumber(
    shortestOutboxPollIntervalMilliseconds,
    longestOutboxPollIntervalMilliseconds,
    defaultOutboxPollIntervalMilliseconds,
  ),
});

export interface EventPublisherSettings {
  readonly leaseSeconds: number;
  readonly pollIntervalMilliseconds: number;
}

export interface QueueConsumerSettings extends WagerTransactionConsumerSettings {
  readonly waitTimeSeconds: number;
}

export class AwsConfiguration {
  private constructor(
    readonly region: string,
    readonly endpointUrl: string | undefined,
    readonly accessKeyId: string,
    readonly secretAccessKey: string,
    readonly queues: {
      readonly wagerTransactions: string;
      readonly wagerTransactionsDeadLetter: string;
      readonly wageringEvents: string;
    },
    readonly consumer: QueueConsumerSettings,
    readonly publisher: EventPublisherSettings,
  ) {}

  static parse(
    environment: Environment,
  ): EnvironmentParseResult<AwsConfiguration> {
    return mapEnvironment(
      awsEnvironmentSchema,
      environment,
      (parsed) =>
        new AwsConfiguration(
          parsed.AWS_REGION,
          parsed.AWS_ENDPOINT_URL,
          parsed.AWS_ACCESS_KEY_ID,
          parsed.AWS_SECRET_ACCESS_KEY,
          {
            wagerTransactions: parsed.WAGER_TRANSACTIONS_QUEUE,
            wagerTransactionsDeadLetter:
              parsed.WAGER_TRANSACTIONS_DEAD_LETTER_QUEUE,
            wageringEvents: parsed.WAGERING_EVENTS_QUEUE,
          },
          {
            maximumReceiveCount: parsed.SQS_MAXIMUM_RECEIVE_COUNT,
            retryBaseDelaySeconds: parsed.SQS_RETRY_BASE_DELAY_SECONDS,
            waitTimeSeconds: parsed.SQS_WAIT_TIME_SECONDS,
          },
          {
            leaseSeconds: parsed.OUTBOX_LEASE_SECONDS,
            pollIntervalMilliseconds: parsed.OUTBOX_POLL_INTERVAL_MILLISECONDS,
          },
        ),
    );
  }

  static fromEnvironment(environment: Environment): AwsConfiguration {
    return configurationOrThrow(AwsConfiguration.parse(environment));
  }
}
