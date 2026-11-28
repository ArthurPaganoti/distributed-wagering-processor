import { describe, expect, it } from 'bun:test';
import {
  type EventContext,
  IntegrationEvent,
} from '../../../../../src/core/domain/events/integration-event.js';

interface ExampleData {
  readonly value: string;
}

class ExampleHappened extends IntegrationEvent<ExampleData> {
  readonly eventType = 'ExampleHappened';
  readonly version = 3;

  static from(value: string, context: EventContext): ExampleHappened {
    return new ExampleHappened({
      ...context,
      aggregateId: 'aggregate-1',
      data: { value },
    });
  }
}

const occurredAt = new Date('2026-11-28T15:00:00.000Z');

const context: EventContext = {
  eventId: 'event-1',
  correlationId: 'correlation-1',
  causationId: 'message-1',
  occurredAt,
};

describe('IntegrationEvent', () => {
  it('keeps every field of the envelope', () => {
    const event = ExampleHappened.from('something', context);

    expect(event.eventId).toBe('event-1');
    expect(event.eventType).toBe('ExampleHappened');
    expect(event.version).toBe(3);
    expect(event.aggregateId).toBe('aggregate-1');
    expect(event.correlationId).toBe('correlation-1');
    expect(event.causationId).toBe('message-1');
    expect(event.occurredAt).toEqual(occurredAt);
    expect(event.data).toEqual({ value: 'something' });
  });

  it('serializes the envelope with the date in iso 8601', () => {
    expect(ExampleHappened.from('something', context).toJSON()).toEqual({
      eventId: 'event-1',
      eventType: 'ExampleHappened',
      aggregateId: 'aggregate-1',
      correlationId: 'correlation-1',
      causationId: 'message-1',
      occurredAt: '2026-11-28T15:00:00.000Z',
      version: 3,
      data: { value: 'something' },
    });
  });

  it('leaves the causation out of the envelope when there is none', () => {
    const event = ExampleHappened.from('something', {
      eventId: 'event-1',
      correlationId: 'correlation-1',
      occurredAt,
    });

    expect(event.causationId).toBeUndefined();
    expect(Object.keys(event.toJSON())).not.toContain('causationId');
  });

  it('writes the same json every time', () => {
    const event = ExampleHappened.from('something', context);

    expect(JSON.stringify(event)).toBe(JSON.stringify(event.toJSON()));
    expect(JSON.stringify(event)).toBe(
      '{"eventId":"event-1","eventType":"ExampleHappened","aggregateId":"aggregate-1","correlationId":"correlation-1","occurredAt":"2026-11-28T15:00:00.000Z","version":3,"data":{"value":"something"},"causationId":"message-1"}',
    );
  });

  it('gives the envelope a copy of the data that cannot change the event', () => {
    const event = ExampleHappened.from('something', context);
    const envelope = event.toJSON();

    (envelope.data as { value: string }).value = 'changed';

    expect(event.data).toEqual({ value: 'something' });
    expect(event.toJSON().data).toEqual({ value: 'something' });
  });

  it('keeps its own copy of the date', () => {
    const receivedDate = new Date(occurredAt.getTime());
    const event = ExampleHappened.from('something', {
      ...context,
      occurredAt: receivedDate,
    });

    receivedDate.setUTCFullYear(2000);

    expect(event.toJSON().occurredAt).toBe('2026-11-28T15:00:00.000Z');
  });
});
