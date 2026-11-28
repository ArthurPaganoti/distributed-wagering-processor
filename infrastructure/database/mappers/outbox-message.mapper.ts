import type { InferEntity } from '@mikro-orm/postgresql';
import type { OutboxMessage } from '../../../src/integration/domain/outbox/outbox-message.js';
import type { OutboxMessageRecord } from '../records/outbox-message.record.js';

export type OutboxMessageRow = InferEntity<typeof OutboxMessageRecord>;

export function outboxMessageToRow(message: OutboxMessage): OutboxMessageRow {
  return {
    id: message.id,
    aggregateId: message.aggregateId,
    eventType: message.eventType,
    payload: { ...message.payload },
    occurredAt: message.occurredAt,
    attempts: message.attempts,
    nextAttemptAt: message.nextAttemptAt ?? null,
    publishedAt: message.publishedAt ?? null,
  };
}
