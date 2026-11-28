import { describe, expect, it } from 'bun:test';
import {
  type EventContext,
  IntegrationEvent,
} from '../../../../../src/integration/contracts/integration-event.js';
import { OutboxMessageAlreadyPublishedError } from '../../../../../src/integration/domain/outbox/errors/outbox-message-already-published.error.js';
import {
  OutboxMessage,
  type OutboxMessageState,
  outboxRetryBackoff,
} from '../../../../../src/integration/domain/outbox/outbox-message.js';
import { DomainError } from '../../../../../src/shared/errors/domain.error.js';

class SomethingHappened extends IntegrationEvent<{ readonly value: string }> {
  readonly eventType = 'SomethingHappened';
  readonly version = 1;

  static from(context: EventContext): SomethingHappened {
    return new SomethingHappened({
      ...context,
      aggregateId: 'aggregate-1',
      data: { value: 'value-1' },
    });
  }
}

const occurredAt = new Date('2026-11-28T10:00:00.000Z');
const now = new Date('2026-11-28T11:00:00.000Z');

function enqueued(): OutboxMessage {
  return OutboxMessage.enqueue(
    SomethingHappened.from({
      eventId: 'event-1',
      correlationId: 'correlation-1',
      causationId: 'message-1',
      occurredAt,
    }),
  );
}

const state: OutboxMessageState = {
  id: 'event-1',
  aggregateId: 'aggregate-1',
  eventType: 'SomethingHappened',
  payload: { eventId: 'event-1' },
  occurredAt,
  attempts: 2,
  nextAttemptAt: new Date('2026-11-28T10:30:00.000Z'),
  publishedAt: undefined,
};

describe('OutboxMessage', () => {
  describe('enqueue', () => {
    it('keeps the identity of the event', () => {
      const message = enqueued();

      expect(message.id).toBe('event-1');
      expect(message.aggregateId).toBe('aggregate-1');
      expect(message.eventType).toBe('SomethingHappened');
      expect(message.occurredAt).toEqual(occurredAt);
    });

    it('stores the serialized envelope of the event as plain json', () => {
      expect(enqueued().payload).toEqual({
        eventId: 'event-1',
        eventType: 'SomethingHappened',
        aggregateId: 'aggregate-1',
        correlationId: 'correlation-1',
        causationId: 'message-1',
        occurredAt: '2026-11-28T10:00:00.000Z',
        version: 1,
        data: { value: 'value-1' },
      });
    });

    it('starts pending, without attempts and due right away', () => {
      const message = enqueued();

      expect(message.attempts).toBe(0);
      expect(message.nextAttemptAt).toBeUndefined();
      expect(message.publishedAt).toBeUndefined();
      expect(message.isPending()).toBe(true);
      expect(message.isDue(occurredAt)).toBe(true);
    });
  });

  describe('rehydrate', () => {
    it('rebuilds the stored state', () => {
      const message = OutboxMessage.rehydrate(state);

      expect(message.id).toBe('event-1');
      expect(message.aggregateId).toBe('aggregate-1');
      expect(message.eventType).toBe('SomethingHappened');
      expect(message.payload).toEqual({ eventId: 'event-1' });
      expect(message.occurredAt).toEqual(occurredAt);
      expect(message.attempts).toBe(2);
      expect(message.nextAttemptAt).toEqual(
        new Date('2026-11-28T10:30:00.000Z'),
      );
      expect(message.publishedAt).toBeUndefined();
    });

    it('rebuilds a published message', () => {
      const message = OutboxMessage.rehydrate({ ...state, publishedAt: now });

      expect(message.publishedAt).toEqual(now);
      expect(message.isPending()).toBe(false);
    });

    it('does not share dates with the stored state', () => {
      const nextAttemptAt = new Date('2026-11-28T10:30:00.000Z');
      const message = OutboxMessage.rehydrate({ ...state, nextAttemptAt });

      nextAttemptAt.setUTCFullYear(2000);
      message.nextAttemptAt?.setUTCFullYear(2001);

      expect(message.nextAttemptAt).toEqual(
        new Date('2026-11-28T10:30:00.000Z'),
      );
    });
  });

  describe('isDue', () => {
    const scheduled = OutboxMessage.rehydrate(state);

    it('is not due before the next attempt', () => {
      expect(scheduled.isDue(new Date('2026-11-28T10:29:59.999Z'))).toBe(false);
    });

    it('is due at the next attempt', () => {
      expect(scheduled.isDue(new Date('2026-11-28T10:30:00.000Z'))).toBe(true);
    });

    it('is never due once published', () => {
      const published = OutboxMessage.rehydrate({ ...state, publishedAt: now });

      expect(published.isDue(now)).toBe(false);
    });
  });

  describe('markPublished', () => {
    it('records when the message was published', () => {
      const message = enqueued();

      message.markPublished(now);

      expect(message.publishedAt).toEqual(now);
      expect(message.isPending()).toBe(false);
    });

    it('refuses to publish the same message twice', () => {
      const message = enqueued();

      message.markPublished(now);

      expect(() => {
        message.markPublished(now);
      }).toThrow(OutboxMessageAlreadyPublishedError);
      expect(message.publishedAt).toEqual(now);
    });
  });

  describe('scheduleRetry', () => {
    it('doubles the delay at each attempt', () => {
      const message = enqueued();
      const delays: number[] = [];

      for (let attempt = 0; attempt < 4; attempt += 1) {
        message.scheduleRetry(now);
        delays.push((message.nextAttemptAt?.getTime() ?? 0) - now.getTime());
      }

      expect(delays).toEqual([1_000, 2_000, 4_000, 8_000]);
      expect(message.attempts).toBe(4);
      expect(message.isDue(now)).toBe(false);
    });

    it('never waits longer than the maximum delay', () => {
      const message = OutboxMessage.rehydrate({ ...state, attempts: 2_000 });

      message.scheduleRetry(now);

      expect((message.nextAttemptAt?.getTime() ?? 0) - now.getTime()).toBe(
        outboxRetryBackoff.maximumDelay,
      );
    });

    it('refuses to retry a published message', () => {
      const message = enqueued();

      message.markPublished(now);

      expect(() => {
        message.scheduleRetry(now);
      }).toThrow(OutboxMessageAlreadyPublishedError);
      expect(message.attempts).toBe(0);
    });
  });
});

describe('OutboxMessageAlreadyPublishedError', () => {
  it('carries a stable code and the message id', () => {
    const error = new OutboxMessageAlreadyPublishedError('event-1');

    expect(error).toBeInstanceOf(DomainError);
    expect(error.name).toBe('OutboxMessageAlreadyPublishedError');
    expect(error.code).toBe('OUTBOX_MESSAGE_ALREADY_PUBLISHED');
    expect(error.outboxMessageId).toBe('event-1');
    expect(error.message).toBe(
      'The outbox message event-1 was already published',
    );
  });
});
