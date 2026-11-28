import type { SQSClient } from '@aws-sdk/client-sqs';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'bun:test';
import { MikroOrmOutboxStore } from '../../../infrastructure/database/repositories/mikro-orm-outbox-store.js';
import { SqsEventPublisher } from '../../../infrastructure/messaging/sqs-event-publisher.js';
import { SystemClock } from '../../../infrastructure/system/system-clock.js';
import { PublishOutboxMessagesUseCase } from '../../../src/integration/application/use-cases/publish-outbox-messages/publish-outbox-messages.use-case.js';
import {
  type EventContext,
  IntegrationEvent,
} from '../../../src/integration/contracts/integration-event.js';
import { OutboxMessage } from '../../../src/integration/domain/outbox/outbox-message.js';
import { RecordingTelemetry } from '../../support/recording-telemetry.js';
import {
  createTestQueueClient,
  TemporaryEventsQueue,
} from '../../support/temporary-queues.js';
import { WageringTestApplication } from '../../support/wagering-test-application.js';

class SomethingHappened extends IntegrationEvent<{
  readonly sequence: number;
}> {
  readonly eventType = 'SomethingHappened';
  readonly version = 1;

  static numbered(sequence: number, occurredAt: Date): SomethingHappened {
    const context: EventContext = {
      eventId: crypto.randomUUID(),
      correlationId: 'correlation-1',
      occurredAt,
    };

    return new SomethingHappened({
      ...context,
      aggregateId: crypto.randomUUID(),
      data: { sequence },
    });
  }
}

let application: WageringTestApplication;
let client: SQSClient;
let eventsQueue: TemporaryEventsQueue;
let store: MikroOrmOutboxStore;

beforeAll(async () => {
  application = await WageringTestApplication.start();
  client = createTestQueueClient();
  store = new MikroOrmOutboxStore(application.objectRelationalMapper);
});

afterAll(async () => {
  client.destroy();
  await application.stop();
});

beforeEach(async () => {
  await drainEverything();
  eventsQueue = await TemporaryEventsQueue.create(client);
});

afterEach(async () => {
  await eventsQueue.delete();
});

async function drainEverything(): Promise<void> {
  await application.inspector.query(
    'UPDATE outbox_messages SET published_at = now() WHERE published_at IS NULL',
  );
}

async function enqueue(
  count: number,
  occurredAt = new Date(),
): Promise<OutboxMessage[]> {
  const messages = Array.from({ length: count }, (_value, index) =>
    OutboxMessage.enqueue(
      SomethingHappened.numbered(index, new Date(occurredAt.getTime() + index)),
    ),
  );

  await application.unitOfWork.run((repositories) =>
    repositories.outbox.add(messages),
  );

  return messages;
}

function publisher(
  leaseMilliseconds = 30_000,
  queueName = eventsQueue.queueName,
  batchSize = 10,
) {
  return new PublishOutboxMessagesUseCase(
    store,
    new SqsEventPublisher(client, queueName),
    new SystemClock(),
    { batchSize, leaseMilliseconds },
    new RecordingTelemetry(),
  );
}

async function rowOf(id: string) {
  const [row] = await application.inspector.query(
    'SELECT attempts, next_attempt_at, published_at FROM outbox_messages WHERE id = $1::uuid',
    [id],
  );

  return row;
}

async function publishUntilEmpty(
  useCase: PublishOutboxMessagesUseCase,
): Promise<void> {
  for (let round = 0; round < 50; round += 1) {
    const result = await useCase.execute();

    if (result.claimed === 0) {
      return;
    }
  }
}

describe('Outbox publisher against PostgreSQL and MiniStack', () => {
  describe('claiming', () => {
    it('claims the due events in the order they happened and leases them', async () => {
      const messages = await enqueue(3);
      const leaseUntil = new Date(Date.now() + 60_000);

      const claimed = await store.claimDue({
        dueAt: new Date(),
        leaseUntil,
        limit: 10,
      });

      expect(claimed.map((message) => message.id)).toEqual(
        messages.map((message) => message.id),
      );
      expect(claimed[0]?.nextAttemptAt).toEqual(leaseUntil);
      expect(claimed[0]?.payload).toEqual(
        messages[0]?.payload as Record<string, unknown>,
      );
      expect(claimed[0]?.occurredAt).toEqual(messages[0]?.occurredAt as Date);
    });

    it('does not hand the same events to anyone else while the lease lasts', async () => {
      await enqueue(2);

      const dueAt = new Date();

      await store.claimDue({
        dueAt,
        leaseUntil: new Date(Date.now() + 60_000),
        limit: 10,
      });

      const second = await store.claimDue({
        dueAt,
        leaseUntil: new Date(Date.now() + 60_000),
        limit: 10,
      });

      expect(second).toEqual([]);
    });

    it('hands the events out again once the lease expires', async () => {
      const messages = await enqueue(1);

      await store.claimDue({
        dueAt: new Date(),
        leaseUntil: new Date(Date.now() + 100),
        limit: 10,
      });
      await Bun.sleep(150);

      const again = await store.claimDue({
        dueAt: new Date(),
        leaseUntil: new Date(Date.now() + 60_000),
        limit: 10,
      });

      expect(again.map((message) => message.id)).toEqual([messages[0]?.id]);
    });

    it('gives two simultaneous claims different events', async () => {
      const messages = await enqueue(20);
      const dueAt = new Date();
      const leaseUntil = new Date(Date.now() + 60_000);

      const [first, second] = await Promise.all([
        store.claimDue({ dueAt, leaseUntil, limit: 20 }),
        store.claimDue({ dueAt, leaseUntil, limit: 20 }),
      ]);

      const firstIds = new Set(first.map((message) => message.id));
      const overlap = second.filter((message) => firstIds.has(message.id));

      expect(overlap).toEqual([]);
      expect(first.length + second.length).toBe(messages.length);
    });

    it('respects the limit and leaves published events out', async () => {
      const messages = await enqueue(3);

      await application.inspector.query(
        'UPDATE outbox_messages SET published_at = now() WHERE id = $1::uuid',
        [messages[0]?.id],
      );

      const claimed = await store.claimDue({
        dueAt: new Date(),
        leaseUntil: new Date(Date.now() + 60_000),
        limit: 1,
      });

      expect(claimed.map((message) => message.id)).toEqual([messages[1]?.id]);
    });
  });

  describe('publishing', () => {
    it('publishes each event once with its envelope and marks it as published', async () => {
      const messages = await enqueue(3);

      const result = await publisher().execute();

      expect(result).toEqual({
        claimed: 3,
        published: 3,
        failed: 0,
        failureReasons: [],
      });

      const received = await eventsQueue.drain();

      expect(
        received.map((message) => JSON.parse(message.Body ?? '{}') as unknown),
      ).toEqual(messages.map((message) => message.payload));
      expect(
        received.map((message) => message.Attributes?.MessageDeduplicationId),
      ).toEqual(messages.map((message) => message.id));
      expect(
        received.map((message) => message.Attributes?.MessageGroupId),
      ).toEqual(messages.map((message) => message.aggregateId));

      for (const message of messages) {
        expect((await rowOf(message.id))?.['published_at']).not.toBeNull();
      }
    });

    it('lets two publishers drain the same outbox without losing or repeating events', async () => {
      const messages = await enqueue(50);

      await Promise.all([
        publishUntilEmpty(publisher()),
        publishUntilEmpty(publisher()),
      ]);

      const received = await eventsQueue.drain();
      const eventIds = received.map(
        (message) => message.Attributes?.MessageDeduplicationId,
      );

      expect(new Set(eventIds).size).toBe(50);
      expect(eventIds).toHaveLength(50);
      expect(new Set(eventIds)).toEqual(
        new Set(messages.map((message) => message.id)),
      );
    });

    it('lets another publisher take over when the first dies after claiming', async () => {
      const messages = await enqueue(2);

      await store.claimDue({
        dueAt: new Date(),
        leaseUntil: new Date(Date.now() + 300),
        limit: 10,
      });

      const beforeTheLeaseExpires = await publisher().execute();

      await Bun.sleep(350);

      const afterTheLeaseExpires = await publisher().execute();

      expect(beforeTheLeaseExpires.claimed).toBe(0);
      expect(afterTheLeaseExpires).toEqual({
        claimed: 2,
        published: 2,
        failed: 0,
        failureReasons: [],
      });
      expect(
        (await eventsQueue.drain()).map(
          (message) => message.Attributes?.MessageDeduplicationId,
        ),
      ).toEqual(messages.map((message) => message.id));
    });

    it('keeps a publication repeated after a crash safe, because the queue drops the duplicate', async () => {
      const [message] = await enqueue(1);
      const [claimed] = await store.claimDue({
        dueAt: new Date(),
        leaseUntil: new Date(Date.now() + 300),
        limit: 10,
      });

      await new SqsEventPublisher(client, eventsQueue.queueName).publish([
        claimed as OutboxMessage,
      ]);
      await Bun.sleep(350);
      await publisher().execute();

      const received = await eventsQueue.drain();

      expect(
        received.map((entry) => entry.Attributes?.MessageDeduplicationId),
      ).toEqual([message?.id]);
      expect((await rowOf(message?.id ?? ''))?.['published_at']).not.toBeNull();
    });

    it('keeps what another publisher recorded when a late publisher saves the same batch', async () => {
      const [takenOver, stillPending] = await enqueue(2);
      const lateBatch = await store.claimDue({
        dueAt: new Date(),
        leaseUntil: new Date(Date.now() + 60_000),
        limit: 10,
      });

      await application.inspector.query(
        'UPDATE outbox_messages SET published_at = now() WHERE id = $1::uuid',
        [takenOver?.id],
      );

      const publishedByTheOther = (await rowOf(takenOver?.id ?? ''))?.[
        'published_at'
      ];
      const finishedAt = new Date();
      const [lateTakenOver, lateStillPending] = lateBatch;

      lateTakenOver?.scheduleRetry(finishedAt);
      lateStillPending?.markPublished(finishedAt);
      await store.save(lateBatch);

      const takenOverRow = await rowOf(takenOver?.id ?? '');
      const stillPendingRow = await rowOf(stillPending?.id ?? '');

      expect(takenOverRow?.['published_at']).toEqual(publishedByTheOther);
      expect(takenOverRow?.['attempts']).toBe(0);
      expect(stillPendingRow?.['published_at']).toEqual(finishedAt);
    });

    it('schedules a retry with backoff when the queue does not exist', async () => {
      const [message] = await enqueue(1);
      const startedAt = Date.now();

      const result = await publisher(
        30_000,
        `missing-${crypto.randomUUID()}.fifo`,
      ).execute();

      expect(result).toMatchObject({ claimed: 1, published: 0, failed: 1 });
      expect(result.failureReasons).toHaveLength(1);
      expect(result.failureReasons[0]).toContain('queue');

      const row = await rowOf(message?.id ?? '');

      expect(row?.['attempts']).toBe(1);
      expect(row?.['published_at']).toBeNull();

      const nextAttempt = new Date(
        row?.['next_attempt_at'] as string,
      ).getTime();

      expect(nextAttempt).toBeGreaterThanOrEqual(startedAt + 1_000);
      expect(nextAttempt).toBeLessThan(startedAt + 30_000);
    });

    it('publishes a round larger than one sqs batch in a single pass, each event once', async () => {
      const messages = await enqueue(35);

      const result = await publisher(
        30_000,
        eventsQueue.queueName,
        100,
      ).execute();
      const received = await eventsQueue.drain();
      const receivedIds = received.map(
        (entry) => entry.Attributes?.MessageDeduplicationId,
      );
      const [counts] = await application.inspector.query(
        'SELECT count(*) FILTER (WHERE published_at IS NOT NULL)::int AS published FROM outbox_messages WHERE id = ANY($1::uuid[])',
        [messages.map((message) => message.id)],
      );

      expect(result).toMatchObject({ claimed: 35, published: 35, failed: 0 });
      expect(new Set(receivedIds)).toEqual(
        new Set(messages.map((message) => message.id)),
      );
      expect(receivedIds).toHaveLength(35);
      expect(counts?.['published']).toBe(35);
    });

    it('publishes nothing when nothing is due', async () => {
      expect(await publisher().execute()).toEqual({
        claimed: 0,
        published: 0,
        failed: 0,
        failureReasons: [],
      });
    });
  });
});
