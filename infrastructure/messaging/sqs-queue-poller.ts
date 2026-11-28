import {
  ChangeMessageVisibilityCommand,
  DeleteMessageCommand,
  GetQueueUrlCommand,
  type Message,
  ReceiveMessageCommand,
  SendMessageCommand,
  type SQSClient,
} from '@aws-sdk/client-sqs';
import type { LoggerService, OnModuleDestroy } from '@nestjs/common';
import {
  type QueueDecision,
  QueueDecisionKind,
  type QueueMessageHandler,
  type ReceivedQueueMessage,
} from '../../src/shared/adapters/inbound/messaging/queue-message-handler.js';

export interface SqsQueuePollerSettings {
  readonly queueName: string;
  readonly deadLetterQueueName: string;
  readonly waitTimeSeconds: number;
  readonly batchSize: number;
  readonly pauseAfterFailureMilliseconds: number;
}

interface QueueUrls {
  readonly queue: string;
  readonly deadLetterQueue: string;
}

const firstReceiveCount = 1;
const releasedVisibilitySeconds = 0;
const deadLetterGroupFallback = 'dead-letter';
const stringAttributeType = 'String';

function messageIdOf(message: Message): string {
  return message.MessageId ?? '';
}

function bodyOf(message: Message): string {
  return message.Body ?? '';
}

function toReceivedQueueMessage(message: Message): ReceivedQueueMessage {
  const receiveCount = message.Attributes?.ApproximateReceiveCount;

  return {
    queueMessageId: messageIdOf(message),
    body: bodyOf(message),
    receiveCount:
      receiveCount === undefined ? firstReceiveCount : Number(receiveCount),
  };
}

export class SqsQueuePoller implements OnModuleDestroy {
  private running = false;
  private pollingLoop: Promise<void> | undefined;
  private abortController = new AbortController();
  private urls: QueueUrls | undefined;

  constructor(
    private readonly queueClient: SQSClient,
    private readonly handler: QueueMessageHandler,
    private readonly settings: SqsQueuePollerSettings,
    private readonly logger: LoggerService,
  ) {}

  get isRunning(): boolean {
    return this.running;
  }

  async start(): Promise<void> {
    if (this.running) {
      return;
    }

    await this.resolveUrls();

    this.running = true;
    this.abortController = new AbortController();

    this.pollingLoop = this.run();
  }

  async stop(): Promise<void> {
    this.running = false;
    this.abortController.abort();

    await this.pollingLoop;

    this.pollingLoop = undefined;
  }

  async onModuleDestroy(): Promise<void> {
    await this.stop();
  }

  async pollOnce(): Promise<number> {
    const urls = await this.resolveUrls();
    const messages = await this.receive(urls);

    await this.processBatch(urls, messages);

    return messages.length;
  }

  private async run(): Promise<void> {
    while (this.running) {
      try {
        await this.pollOnce();
      } catch (error) {
        if (!this.running) {
          break;
        }

        this.logger.error(
          `Could not receive messages: ${String(error)}`,
          SqsQueuePoller.name,
        );

        await Bun.sleep(this.settings.pauseAfterFailureMilliseconds);
      }
    }
  }

  private async resolveUrls(): Promise<QueueUrls> {
    if (this.urls !== undefined) {
      return this.urls;
    }

    const [queue, deadLetterQueue] = await Promise.all([
      this.queueUrlOf(this.settings.queueName),
      this.queueUrlOf(this.settings.deadLetterQueueName),
    ]);

    this.urls = { queue, deadLetterQueue };

    return this.urls;
  }

  private async queueUrlOf(queueName: string): Promise<string> {
    const queueUrlResponse = await this.queueClient.send(
      new GetQueueUrlCommand({ QueueName: queueName }),
    );

    if (queueUrlResponse.QueueUrl === undefined) {
      throw new Error(`The queue ${queueName} has no url`);
    }

    return queueUrlResponse.QueueUrl;
  }

  private async receive(urls: QueueUrls): Promise<Message[]> {
    const receiveResponse = await this.queueClient.send(
      new ReceiveMessageCommand({
        QueueUrl: urls.queue,
        MaxNumberOfMessages: this.settings.batchSize,
        WaitTimeSeconds: this.settings.waitTimeSeconds,
        MessageSystemAttributeNames: [
          'ApproximateReceiveCount',
          'MessageGroupId',
        ],
      }),
      { abortSignal: this.abortController.signal },
    );

    return receiveResponse.Messages ?? [];
  }

  private async processBatch(
    urls: QueueUrls,
    messages: readonly Message[],
  ): Promise<void> {
    for (const [index, message] of messages.entries()) {
      const isStoppingTheLoop = this.pollingLoop !== undefined && !this.running;

      if (isStoppingTheLoop) {
        await this.release(urls, messages.slice(index));

        return;
      }

      await this.handleMessage(urls, message);
    }
  }

  private async handleMessage(
    urls: QueueUrls,
    message: Message,
  ): Promise<void> {
    let decision: QueueDecision;

    try {
      decision = await this.handler.handle(toReceivedQueueMessage(message));
    } catch (error) {
      this.logger.error(
        `The handler failed for message ${messageIdOf(message)}: ${String(error)}`,
        SqsQueuePoller.name,
      );

      return;
    }

    try {
      await this.apply(urls, message, decision);
    } catch (error) {
      this.logger.error(
        `Could not apply ${decision.kind} to message ${messageIdOf(message)}: ${String(error)}`,
        SqsQueuePoller.name,
      );
    }
  }

  private async apply(
    urls: QueueUrls,
    message: Message,
    decision: QueueDecision,
  ): Promise<void> {
    switch (decision.kind) {
      case QueueDecisionKind.Acknowledge:
        return this.delete(urls, message);

      case QueueDecisionKind.Retry:
        return this.changeVisibility(urls, message, decision.delaySeconds);

      case QueueDecisionKind.DeadLetter:
        return this.moveToDeadLetterQueue(urls, message, decision.reason);
    }
  }

  private async moveToDeadLetterQueue(
    urls: QueueUrls,
    message: Message,
    reason: string,
  ): Promise<void> {
    await this.queueClient.send(
      new SendMessageCommand({
        QueueUrl: urls.deadLetterQueue,
        MessageBody: bodyOf(message),
        MessageGroupId:
          message.Attributes?.MessageGroupId ?? deadLetterGroupFallback,
        MessageDeduplicationId: message.MessageId,
        MessageAttributes: {
          failureReason: { DataType: stringAttributeType, StringValue: reason },
        },
      }),
    );

    await this.delete(urls, message);
  }

  private async delete(urls: QueueUrls, message: Message): Promise<void> {
    await this.queueClient.send(
      new DeleteMessageCommand({
        QueueUrl: urls.queue,
        ReceiptHandle: message.ReceiptHandle,
      }),
    );
  }

  private async changeVisibility(
    urls: QueueUrls,
    message: Message,
    visibilitySeconds: number,
  ): Promise<void> {
    await this.queueClient.send(
      new ChangeMessageVisibilityCommand({
        QueueUrl: urls.queue,
        ReceiptHandle: message.ReceiptHandle,
        VisibilityTimeout: visibilitySeconds,
      }),
    );
  }

  private async release(
    urls: QueueUrls,
    messages: readonly Message[],
  ): Promise<void> {
    await Promise.allSettled(
      messages.map((message) =>
        this.changeVisibility(urls, message, releasedVisibilitySeconds),
      ),
    );
  }
}
