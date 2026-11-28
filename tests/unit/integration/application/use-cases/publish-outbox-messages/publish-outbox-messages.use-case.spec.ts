import { beforeEach, describe, expect, it } from 'bun:test';
import {
  EventPublisherPort,
  type PublicationReport,
} from '../../../../../../src/integration/application/ports/event-publisher.port.js';
import {
  type OutboxClaim,
  OutboxStorePort,
} from '../../../../../../src/integration/application/ports/outbox-store.port.js';
import { PublishOutboxMessagesUseCase } from '../../../../../../src/integration/application/use-cases/publish-outbox-messages/publish-outbox-messages.use-case.js';
import { OutboxMessage } from '../../../../../../src/integration/domain/outbox/outbox-message.js';
import { FixedClock } from '../../../../../support/in-memory-wagering.js';
import { RecordingTelemetry } from '../../../../../support/recording-telemetry.js';

const now = new Date('2026-11-28T10:00:00.000Z');

function pendingMessage(id: string): OutboxMessage {
  return OutboxMessage.rehydrate({
    id,
    aggregateId: `aggregate-${id}`,
    eventType: 'SomethingHappened',
    payload: { eventId: id },
    occurredAt: now,
    attempts: 0,
    nextAttemptAt: undefined,
    publishedAt: undefined,
  });
}

class RecordingOutboxStore extends OutboxStorePort {
  claims: OutboxClaim[] = [];
  saved: OutboxMessage[] = [];

  constructor(private readonly due: OutboxMessage[]) {
    super();
  }

  claimDue(claim: OutboxClaim): Promise<OutboxMessage[]> {
    this.claims.push(claim);

    return Promise.resolve(this.due.slice(0, claim.limit));
  }

  save(messages: readonly OutboxMessage[]): Promise<void> {
    this.saved.push(...messages);

    return Promise.resolve();
  }
}

class ScriptedEventPublisher extends EventPublisherPort {
  published: OutboxMessage[][] = [];

  constructor(
    private readonly outcome: (
      messages: readonly OutboxMessage[],
    ) => Promise<PublicationReport>,
  ) {
    super();
  }

  publish(messages: readonly OutboxMessage[]): Promise<PublicationReport> {
    this.published.push([...messages]);

    return this.outcome(messages);
  }
}

function reportOf(
  publishedIds: string[],
  failureReasons: string[] = [],
): Promise<PublicationReport> {
  return Promise.resolve({
    publishedIds: new Set(publishedIds),
    failureReasons,
  });
}

const publishEverything = (messages: readonly OutboxMessage[]) =>
  reportOf(messages.map((message) => message.id));

let clock: FixedClock;
let telemetry: RecordingTelemetry;

function useCase(store: OutboxStorePort, publisher: EventPublisherPort) {
  return new PublishOutboxMessagesUseCase(
    store,
    publisher,
    clock,
    {
      batchSize: 2,
      leaseMilliseconds: 30_000,
    },
    telemetry,
  );
}

beforeEach(() => {
  clock = new FixedClock(now);
  telemetry = new RecordingTelemetry();
});

describe('PublishOutboxMessagesUseCase', () => {
  it('claims the due messages with a lease and the batch size', async () => {
    const store = new RecordingOutboxStore([]);

    await useCase(
      store,
      new ScriptedEventPublisher(publishEverything),
    ).execute();

    expect(store.claims).toEqual([
      {
        dueAt: now,
        leaseUntil: new Date('2026-11-28T10:00:30.000Z'),
        limit: 2,
      },
    ]);
  });

  it('does nothing when nothing is due', async () => {
    const store = new RecordingOutboxStore([]);
    const publisher = new ScriptedEventPublisher(publishEverything);

    const result = await useCase(store, publisher).execute();

    expect(result).toEqual({
      claimed: 0,
      published: 0,
      failed: 0,
      failureReasons: [],
    });
    expect(publisher.published).toEqual([]);
    expect(store.saved).toEqual([]);
  });

  it('publishes the claimed messages and records them as published', async () => {
    const store = new RecordingOutboxStore([
      pendingMessage('event-1'),
      pendingMessage('event-2'),
    ]);
    const publisher = new ScriptedEventPublisher(publishEverything);

    clock.set(new Date('2026-11-28T10:00:01.000Z'));

    const result = await useCase(store, publisher).execute();

    expect(result).toEqual({
      claimed: 2,
      published: 2,
      failed: 0,
      failureReasons: [],
    });
    expect(publisher.published[0]?.map((message) => message.id)).toEqual([
      'event-1',
      'event-2',
    ]);
    expect(store.saved.map((message) => message.publishedAt)).toEqual([
      new Date('2026-11-28T10:00:01.000Z'),
      new Date('2026-11-28T10:00:01.000Z'),
    ]);
  });

  it('schedules a retry for the messages the queue refused', async () => {
    const store = new RecordingOutboxStore([
      pendingMessage('event-1'),
      pendingMessage('event-2'),
    ]);
    const publisher = new ScriptedEventPublisher(() =>
      reportOf(['event-2'], ['ThrottlingException: slow down']),
    );

    const result = await useCase(store, publisher).execute();

    expect(result).toEqual({
      claimed: 2,
      published: 1,
      failed: 1,
      failureReasons: ['ThrottlingException: slow down'],
    });

    const [refused, accepted] = store.saved;

    expect(refused?.isPending()).toBe(true);
    expect(refused?.attempts).toBe(1);
    expect(refused?.nextAttemptAt).toEqual(
      new Date('2026-11-28T10:00:01.000Z'),
    );
    expect(accepted?.isPending()).toBe(false);
  });

  it('schedules a retry for every message when the queue cannot be reached', async () => {
    const store = new RecordingOutboxStore([
      pendingMessage('event-1'),
      pendingMessage('event-2'),
    ]);
    const publisher = new ScriptedEventPublisher(() =>
      Promise.reject(new Error('sqs is down')),
    );

    const result = await useCase(store, publisher).execute();

    expect(result).toEqual({
      claimed: 2,
      published: 0,
      failed: 2,
      failureReasons: ['Error: sqs is down'],
    });
    expect(store.saved.every((message) => message.attempts === 1)).toBe(true);
  });

  it('ignores ids the publisher reports that were not in the batch', async () => {
    const store = new RecordingOutboxStore([pendingMessage('event-1')]);
    const publisher = new ScriptedEventPublisher(() =>
      reportOf(['event-1', 'another-event']),
    );

    expect(await useCase(store, publisher).execute()).toEqual({
      claimed: 1,
      published: 1,
      failed: 0,
      failureReasons: [],
    });
  });

  it('records how long each published event waited and schedules nothing', async () => {
    const store = new RecordingOutboxStore([
      pendingMessage('event-1'),
      pendingMessage('event-2'),
    ]);

    clock.set(new Date('2026-11-28T10:00:01.500Z'));
    await useCase(
      store,
      new ScriptedEventPublisher(publishEverything),
    ).execute();

    expect(telemetry.publicationLags).toEqual([1_500, 1_500]);
    expect(telemetry.retries).toEqual([]);
  });

  it('counts the refused events as outbox retries', async () => {
    const store = new RecordingOutboxStore([
      pendingMessage('event-1'),
      pendingMessage('event-2'),
    ]);
    const publisher = new ScriptedEventPublisher(() =>
      Promise.reject(new Error('sqs is down')),
    );

    await useCase(store, publisher).execute();

    expect(telemetry.retries).toEqual([{ source: 'outbox', count: 2 }]);
    expect(telemetry.publicationLags).toEqual([]);
  });

  it('records nothing when nothing is due', async () => {
    await useCase(
      new RecordingOutboxStore([]),
      new ScriptedEventPublisher(publishEverything),
    ).execute();

    expect(telemetry.retries).toEqual([]);
    expect(telemetry.publicationLags).toEqual([]);
  });
});
