import {
  GetQueueUrlCommand,
  SendMessageBatchCommand,
  type SQSClient,
} from '@aws-sdk/client-sqs';
import { describe, expect, it } from 'bun:test';
import {
  maximumSqsBatchSize,
  SqsEventPublisher,
} from '../../../../infrastructure/messaging/sqs-event-publisher.js';
import { OutboxMessage } from '../../../../src/integration/domain/outbox/outbox-message.js';
import { rejectionOf } from '../../../support/rejection.js';

function message(id: string): OutboxMessage {
  return OutboxMessage.rehydrate({
    id,
    aggregateId: `aggregate-${id}`,
    eventType: 'SomethingHappened',
    payload: { eventId: id, data: { value: 1 } },
    occurredAt: new Date('2026-11-28T10:00:00.000Z'),
    attempts: 0,
    nextAttemptAt: undefined,
    publishedAt: undefined,
  });
}

function fakeClient(answer: (command: unknown) => unknown): {
  client: SQSClient;
  commands: unknown[];
} {
  const commands: unknown[] = [];
  const client = {
    send: (command: unknown) => {
      commands.push(command);

      return Promise.resolve(answer(command));
    },
  } as unknown as SQSClient;

  return { client, commands };
}

interface FailedEntry {
  readonly Id: string;
  readonly Code?: string;
  readonly Message?: string;
}

function answerWith(
  successfulIds: string[],
  failedEntries: FailedEntry[] = [],
) {
  return (command: unknown) =>
    command instanceof GetQueueUrlCommand
      ? { QueueUrl: 'http://queue/events.fifo' }
      : {
          Successful: successfulIds.map((id) => ({ Id: id })),
          Failed: failedEntries,
        };
}

describe('SqsEventPublisher', () => {
  it('sends the envelope of each message with its group and deduplication ids', async () => {
    const { client, commands } = fakeClient(answerWith(['0', '1']));

    const published = await new SqsEventPublisher(
      client,
      'events.fifo',
    ).publish([message('event-1'), message('event-2')]);

    expect(published).toEqual({
      publishedIds: new Set(['event-1', 'event-2']),
      failureReasons: [],
    });

    const batch = commands.find(
      (command) => command instanceof SendMessageBatchCommand,
    ) as SendMessageBatchCommand;

    expect(batch.input.QueueUrl).toBe('http://queue/events.fifo');
    expect(batch.input.Entries).toEqual([
      {
        Id: '0',
        MessageBody: JSON.stringify({ eventId: 'event-1', data: { value: 1 } }),
        MessageGroupId: 'aggregate-event-1',
        MessageDeduplicationId: 'event-1',
      },
      {
        Id: '1',
        MessageBody: JSON.stringify({ eventId: 'event-2', data: { value: 1 } }),
        MessageGroupId: 'aggregate-event-2',
        MessageDeduplicationId: 'event-2',
      },
    ]);
  });

  it('reports only the messages the queue accepted, with the reason of each refusal', async () => {
    const { client } = fakeClient(
      answerWith(
        ['1'],
        [
          { Id: '0', Code: 'ThrottlingException', Message: 'slow down' },
          { Id: '2' },
        ],
      ),
    );

    const report = await new SqsEventPublisher(client, 'events.fifo').publish([
      message('event-1'),
      message('event-2'),
      message('event-3'),
    ]);

    expect(report).toEqual({
      publishedIds: new Set(['event-2']),
      failureReasons: [
        'ThrottlingException: slow down',
        'UnknownError: no message',
      ],
    });
  });

  it('reports nothing when the queue answers without results', async () => {
    const { client } = fakeClient((command) =>
      command instanceof GetQueueUrlCommand ? { QueueUrl: 'url' } : {},
    );

    const report = await new SqsEventPublisher(client, 'events.fifo').publish([
      message('event-1'),
    ]);

    expect(report).toEqual({ publishedIds: new Set(), failureReasons: [] });
  });

  it('resolves the queue url only once', async () => {
    const { client, commands } = fakeClient(answerWith(['0']));
    const publisher = new SqsEventPublisher(client, 'events.fifo');

    await publisher.publish([message('event-1')]);
    await publisher.publish([message('event-2')]);

    expect(
      commands.filter((command) => command instanceof GetQueueUrlCommand),
    ).toHaveLength(1);
  });

  it('refuses a queue without url', async () => {
    const { client } = fakeClient(() => ({}));

    const error = await rejectionOf(
      new SqsEventPublisher(client, 'events.fifo').publish([
        message('event-1'),
      ]),
    );

    expect((error as Error).message).toBe('The queue events.fifo has no url');
  });

  it('splits more messages than sqs takes at once into batches of ten sent together', async () => {
    const { client, commands } = fakeClient((command) =>
      command instanceof GetQueueUrlCommand
        ? { QueueUrl: 'url' }
        : {
            Successful: (command as SendMessageBatchCommand).input.Entries?.map(
              (entry) => ({ Id: entry.Id }),
            ),
            Failed: [],
          },
    );
    const messages = Array.from({ length: 25 }, (_value, index) =>
      message(`event-${String(index)}`),
    );

    const report = await new SqsEventPublisher(client, 'events.fifo').publish(
      messages,
    );
    const batches = commands.filter(
      (command) => command instanceof SendMessageBatchCommand,
    ) as SendMessageBatchCommand[];

    expect(batches.map((batch) => batch.input.Entries?.length)).toEqual([
      maximumSqsBatchSize,
      maximumSqsBatchSize,
      5,
    ]);
    expect(report.publishedIds).toEqual(
      new Set(messages.map((entry) => entry.id)),
    );
    expect(report.failureReasons).toEqual([]);
  });

  it('keeps the batches that went through when another one fails', async () => {
    let batchNumber = 0;
    const client = {
      send: (command: unknown) => {
        if (command instanceof GetQueueUrlCommand) {
          return Promise.resolve({ QueueUrl: 'url' });
        }

        batchNumber += 1;

        if (batchNumber === 2) {
          return Promise.reject(new Error('sqs is overloaded'));
        }

        return Promise.resolve({
          Successful: (command as SendMessageBatchCommand).input.Entries?.map(
            (entry) => ({ Id: entry.Id }),
          ),
          Failed: [],
        });
      },
    } as unknown as SQSClient;
    const messages = Array.from({ length: 20 }, (_value, index) =>
      message(`event-${String(index)}`),
    );

    const report = await new SqsEventPublisher(client, 'events.fifo').publish(
      messages,
    );

    expect(report.publishedIds.size).toBe(maximumSqsBatchSize);
    expect(report.failureReasons).toEqual(['Error: sqs is overloaded']);
  });
});
