import {
  GetQueueUrlCommand,
  type BatchResultErrorEntry,
  SendMessageBatchCommand,
  type SendMessageBatchRequestEntry,
  type SQSClient,
} from '@aws-sdk/client-sqs';
import {
  EventPublisherPort,
  type PublicationReport,
} from '../../src/core/application/ports/event-publisher.port.js';
import type { OutboxMessage } from '../../src/core/domain/outbox/outbox-message.js';

export const maximumSqsBatchSize = 10;
const unknownFailureCode = 'UnknownError';
const missingFailureMessage = 'no message';

function batchEntryOf(
  message: OutboxMessage,
  index: number,
): SendMessageBatchRequestEntry {
  return {
    Id: String(index),
    MessageBody: JSON.stringify(message.payload),
    MessageGroupId: message.aggregateId,
    MessageDeduplicationId: message.id,
  };
}

function failureReasonOf(entry: BatchResultErrorEntry): string {
  return `${entry.Code ?? unknownFailureCode}: ${entry.Message ?? missingFailureMessage}`;
}

export class SqsEventPublisher extends EventPublisherPort {
  private queueUrl: string | undefined;

  constructor(
    private readonly queueClient: SQSClient,
    private readonly queueName: string,
  ) {
    super();
  }

  async publish(
    messages: readonly OutboxMessage[],
  ): Promise<PublicationReport> {
    if (messages.length > maximumSqsBatchSize) {
      throw new Error(
        `SQS accepts at most ${String(maximumSqsBatchSize)} messages per batch`,
      );
    }

    const queueUrl = await this.resolveQueueUrl();
    const batchResponse = await this.queueClient.send(
      new SendMessageBatchCommand({
        QueueUrl: queueUrl,
        Entries: messages.map((message, index) => batchEntryOf(message, index)),
      }),
    );

    const successfulEntries = batchResponse.Successful ?? [];
    const failedEntries = batchResponse.Failed ?? [];
    const publishedIds = successfulEntries
      .map((entry) => messages[Number(entry.Id)]?.id)
      .filter((id) => id !== undefined);

    return {
      publishedIds: new Set(publishedIds),
      failureReasons: failedEntries.map((entry) => failureReasonOf(entry)),
    };
  }

  private async resolveQueueUrl(): Promise<string> {
    if (this.queueUrl !== undefined) {
      return this.queueUrl;
    }

    const queueUrlResponse = await this.queueClient.send(
      new GetQueueUrlCommand({ QueueName: this.queueName }),
    );

    if (queueUrlResponse.QueueUrl === undefined) {
      throw new Error(`The queue ${this.queueName} has no url`);
    }

    this.queueUrl = queueUrlResponse.QueueUrl;

    return this.queueUrl;
  }
}
