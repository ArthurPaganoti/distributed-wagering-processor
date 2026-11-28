import {
  CreateQueueCommand,
  DeleteMessageBatchCommand,
  DeleteQueueCommand,
  GetQueueAttributesCommand,
  type Message,
  ReceiveMessageCommand,
  SendMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import { testEnvironment } from './test-environment.js';

export function createTestQueueClient(): SQSClient {
  return new SQSClient({
    region: testEnvironment.AWS_REGION,
    endpoint: testEnvironment.AWS_ENDPOINT_URL,
    credentials: {
      accessKeyId: testEnvironment.AWS_ACCESS_KEY_ID ?? '',
      secretAccessKey: testEnvironment.AWS_SECRET_ACCESS_KEY ?? '',
    },
  });
}

export interface WagerTransactionRequestedData {
  readonly providerId: string;
  readonly externalTransactionId: string;
  readonly idempotencyKey: string;
  readonly playerId: string;
  readonly walletId: string;
  readonly roundId: string;
  readonly gameId: string;
  readonly kind: string;
  readonly money: { readonly amount: string; readonly currency: string };
  readonly referenceExternalTransactionId?: string;
}

export function wagerTransactionRequested(
  data: WagerTransactionRequestedData,
  messageId = `message-${crypto.randomUUID()}`,
): { readonly messageId: string; readonly body: string } {
  return {
    messageId,
    body: JSON.stringify({
      messageId,
      type: 'WagerTransactionRequested',
      occurredAt: '2026-07-29T15:00:00.000Z',
      data,
    }),
  };
}

export class TemporaryQueues {
  private constructor(
    readonly client: SQSClient,
    readonly queueName: string,
    readonly queueUrl: string,
    readonly deadLetterQueueName: string,
    readonly deadLetterQueueUrl: string,
  ) {}

  static async create(
    client: SQSClient,
    options: { maximumReceiveCount: number; visibilityTimeoutSeconds: number },
  ): Promise<TemporaryQueues> {
    const suffix = crypto.randomUUID();
    const deadLetterQueueName = `test-dead-letter-${suffix}.fifo`;
    const deadLetter = await client.send(
      new CreateQueueCommand({
        QueueName: deadLetterQueueName,
        Attributes: { FifoQueue: 'true' },
      }),
    );
    const deadLetterQueueUrl = deadLetter.QueueUrl ?? '';
    const attributes = await client.send(
      new GetQueueAttributesCommand({
        QueueUrl: deadLetterQueueUrl,
        AttributeNames: ['QueueArn'],
      }),
    );
    const queueName = `test-wager-transactions-${suffix}.fifo`;
    const queue = await client.send(
      new CreateQueueCommand({
        QueueName: queueName,
        Attributes: {
          FifoQueue: 'true',
          VisibilityTimeout: String(options.visibilityTimeoutSeconds),
          RedrivePolicy: JSON.stringify({
            deadLetterTargetArn: attributes.Attributes?.QueueArn,
            maxReceiveCount: String(options.maximumReceiveCount),
          }),
        },
      }),
    );

    return new TemporaryQueues(
      client,
      queueName,
      queue.QueueUrl ?? '',
      deadLetterQueueName,
      deadLetterQueueUrl,
    );
  }

  async send(body: string, groupId: string): Promise<void> {
    await this.client.send(
      new SendMessageCommand({
        QueueUrl: this.queueUrl,
        MessageBody: body,
        MessageGroupId: groupId,
        MessageDeduplicationId: crypto.randomUUID(),
      }),
    );
  }

  async deadLetters(): Promise<Message[]> {
    return this.drain(this.deadLetterQueueUrl);
  }

  async pending(): Promise<Message[]> {
    return this.drain(this.queueUrl);
  }

  async delete(): Promise<void> {
    await Promise.allSettled(
      [this.queueUrl, this.deadLetterQueueUrl].map((url) =>
        this.client.send(new DeleteQueueCommand({ QueueUrl: url })),
      ),
    );
  }

  private async drain(url: string): Promise<Message[]> {
    const answer = await this.client.send(
      new ReceiveMessageCommand({
        QueueUrl: url,
        MaxNumberOfMessages: 10,
        WaitTimeSeconds: 1,
        VisibilityTimeout: 30,
        MessageAttributeNames: ['All'],
      }),
    );

    return answer.Messages ?? [];
  }
}

export class TemporaryEventsQueue {
  private constructor(
    readonly client: SQSClient,
    readonly queueName: string,
    readonly queueUrl: string,
  ) {}

  static async create(client: SQSClient): Promise<TemporaryEventsQueue> {
    const queueName = `test-wagering-events-${crypto.randomUUID()}.fifo`;
    const queue = await client.send(
      new CreateQueueCommand({
        QueueName: queueName,
        Attributes: { FifoQueue: 'true' },
      }),
    );

    return new TemporaryEventsQueue(client, queueName, queue.QueueUrl ?? '');
  }

  async drain(): Promise<Message[]> {
    const received: Message[] = [];

    for (;;) {
      const answer = await this.client.send(
        new ReceiveMessageCommand({
          QueueUrl: this.queueUrl,
          MaxNumberOfMessages: 10,
          WaitTimeSeconds: 1,
          VisibilityTimeout: 60,
          MessageSystemAttributeNames: [
            'MessageGroupId',
            'MessageDeduplicationId',
          ],
        }),
      );
      const messages = answer.Messages ?? [];

      if (messages.length === 0) {
        return received;
      }

      received.push(...messages);

      await this.client.send(
        new DeleteMessageBatchCommand({
          QueueUrl: this.queueUrl,
          Entries: messages.map((message, index) => ({
            Id: String(index),
            ReceiptHandle: message.ReceiptHandle,
          })),
        }),
      );
    }
  }

  async delete(): Promise<void> {
    await this.client.send(new DeleteQueueCommand({ QueueUrl: this.queueUrl }));
  }
}
