import {
  DeleteMessageCommand,
  GetQueueAttributesCommand,
  GetQueueUrlCommand,
  ReceiveMessageCommand,
  SendMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import { afterAll, describe, expect, it } from 'bun:test';
import { testEnvironment } from '../../support/test-environment.js';

const queueClient = new SQSClient({
  region: testEnvironment.AWS_REGION,
  endpoint: testEnvironment.AWS_ENDPOINT_URL,
  credentials: {
    accessKeyId: testEnvironment.AWS_ACCESS_KEY_ID ?? '',
    secretAccessKey: testEnvironment.AWS_SECRET_ACCESS_KEY ?? '',
  },
});

const wagerTransactionsQueue = testEnvironment.WAGER_TRANSACTIONS_QUEUE ?? '';
const deadLetterQueue =
  testEnvironment.WAGER_TRANSACTIONS_DEAD_LETTER_QUEUE ?? '';
const wageringEventsQueue = testEnvironment.WAGERING_EVENTS_QUEUE ?? '';

async function queueUrl(queueName: string): Promise<string> {
  const response = await queueClient.send(
    new GetQueueUrlCommand({ QueueName: queueName }),
  );

  return response.QueueUrl ?? '';
}

async function queueAttributes(
  queueName: string,
): Promise<Record<string, string>> {
  const response = await queueClient.send(
    new GetQueueAttributesCommand({
      QueueUrl: await queueUrl(queueName),
      AttributeNames: ['All'],
    }),
  );

  return response.Attributes ?? {};
}

async function receiveMessageWithBody(
  queueName: string,
  body: string,
  visibilityTimeoutSeconds: number,
): Promise<{ receiptHandle: string } | undefined> {
  const response = await queueClient.send(
    new ReceiveMessageCommand({
      QueueUrl: await queueUrl(queueName),
      MaxNumberOfMessages: 10,
      VisibilityTimeout: visibilityTimeoutSeconds,
      WaitTimeSeconds: 1,
    }),
  );
  const message = (response.Messages ?? []).find(
    (receivedMessage) => receivedMessage.Body === body,
  );

  return message?.ReceiptHandle
    ? { receiptHandle: message.ReceiptHandle }
    : undefined;
}

async function deleteMessage(
  queueName: string,
  receiptHandle: string,
): Promise<void> {
  await queueClient.send(
    new DeleteMessageCommand({
      QueueUrl: await queueUrl(queueName),
      ReceiptHandle: receiptHandle,
    }),
  );
}

function uniqueText(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

describe('Queue setup', () => {
  afterAll(() => {
    queueClient.destroy();
  });

  it.each([wagerTransactionsQueue, deadLetterQueue, wageringEventsQueue])(
    'creates %s as a fifo queue',
    async (queueName) => {
      const attributes = await queueAttributes(queueName);

      expect(attributes.FifoQueue).toBe('true');
    },
  );

  it('gives the wager transactions queue a thirty second visibility timeout', async () => {
    const attributes = await queueAttributes(wagerTransactionsQueue);

    expect(attributes.VisibilityTimeout).toBe('30');
  });

  it('sends failing wager transactions to the dead letter queue after five receives', async () => {
    const wagerTransactionsAttributes = await queueAttributes(
      wagerTransactionsQueue,
    );
    const deadLetterAttributes = await queueAttributes(deadLetterQueue);

    expect(
      JSON.parse(wagerTransactionsAttributes.RedrivePolicy ?? '{}'),
    ).toEqual({
      deadLetterTargetArn: deadLetterAttributes.QueueArn,
      maxReceiveCount: '5',
    });
  });

  it('keeps dead letter messages for fourteen days', async () => {
    const attributes = await queueAttributes(deadLetterQueue);

    expect(attributes.MessageRetentionPeriod).toBe('1209600');
  });

  it('delivers a message only once when it is sent twice with the same deduplication id', async () => {
    const body = uniqueText('deduplication');
    const deduplicationId = uniqueText('deduplication-id');

    for (const attempt of [1, 2]) {
      await queueClient.send(
        new SendMessageCommand({
          QueueUrl: await queueUrl(wageringEventsQueue),
          MessageBody: body,
          MessageGroupId: uniqueText(`group-${attempt}`),
          MessageDeduplicationId: deduplicationId,
        }),
      );
    }

    const firstDelivery = await receiveMessageWithBody(
      wageringEventsQueue,
      body,
      30,
    );
    const secondDelivery = await receiveMessageWithBody(
      wageringEventsQueue,
      body,
      30,
    );

    expect(firstDelivery).toBeDefined();
    expect(secondDelivery).toBeUndefined();

    if (firstDelivery) {
      await deleteMessage(wageringEventsQueue, firstDelivery.receiptHandle);
    }
  }, 20000);

  it('moves a message to the dead letter queue once it exceeds the maximum receive count', async () => {
    const body = uniqueText('dead-letter');

    await queueClient.send(
      new SendMessageCommand({
        QueueUrl: await queueUrl(wagerTransactionsQueue),
        MessageBody: body,
        MessageGroupId: uniqueText('group'),
        MessageDeduplicationId: uniqueText('deduplication-id'),
      }),
    );

    for (const receiveAttempt of [1, 2, 3, 4, 5]) {
      const delivery = await receiveMessageWithBody(
        wagerTransactionsQueue,
        body,
        0,
      );

      expect(delivery, `receive attempt ${receiveAttempt}`).toBeDefined();
    }

    const deliveryAfterLimit = await receiveMessageWithBody(
      wagerTransactionsQueue,
      body,
      0,
    );
    const deadLetterDelivery = await receiveMessageWithBody(
      deadLetterQueue,
      body,
      30,
    );

    expect(deliveryAfterLimit).toBeUndefined();
    expect(deadLetterDelivery).toBeDefined();

    if (deadLetterDelivery) {
      await deleteMessage(deadLetterQueue, deadLetterDelivery.receiptHandle);
    }
  }, 30000);

  it('can run the setup again without failing or changing the queues', async () => {
    const attributesBefore = await queueAttributes(wagerTransactionsQueue);

    const setupProcess = Bun.spawn(
      ['docker', 'compose', 'run', '--rm', 'queue-setup'],
      { stdout: 'ignore', stderr: 'pipe' },
    );
    const exitCode = await setupProcess.exited;

    const attributesAfter = await queueAttributes(wagerTransactionsQueue);

    expect(exitCode).toBe(0);
    expect(attributesAfter.RedrivePolicy).toBe(
      attributesBefore.RedrivePolicy ?? '',
    );
    expect(attributesAfter.VisibilityTimeout).toBe(
      attributesBefore.VisibilityTimeout ?? '',
    );
  }, 60000);

  it('applies a changed attribute when the setup runs again', async () => {
    const runSetup = async (visibilityTimeoutSeconds: string) => {
      const setupProcess = Bun.spawn(
        [
          'docker',
          'compose',
          'run',
          '--rm',
          '-e',
          `VISIBILITY_TIMEOUT_SECONDS=${visibilityTimeoutSeconds}`,
          'queue-setup',
        ],
        { stdout: 'ignore', stderr: 'pipe' },
      );

      return setupProcess.exited;
    };

    const changedExitCode = await runSetup('60');
    const changedAttributes = await queueAttributes(wagerTransactionsQueue);
    const restoredExitCode = await runSetup('30');
    const restoredAttributes = await queueAttributes(wagerTransactionsQueue);

    expect(changedExitCode).toBe(0);
    expect(changedAttributes.VisibilityTimeout).toBe('60');
    expect(restoredExitCode).toBe(0);
    expect(restoredAttributes.VisibilityTimeout).toBe('30');
  }, 60000);
});
