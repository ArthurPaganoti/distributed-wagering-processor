import type { MikroORM } from '@mikro-orm/postgresql';
import {
  type OutboxClaim,
  OutboxStorePort,
} from '../../../src/integration/application/ports/outbox-store.port.js';
import { OutboxMessage } from '../../../src/integration/domain/outbox/outbox-message.js';
import { translateTransientFailure } from '../translate-transient-failure.js';

type TimestampColumn = Date | string;

interface ClaimedOutboxRow {
  readonly id: string;
  readonly aggregate_id: string;
  readonly event_type: string;
  readonly payload: Record<string, unknown>;
  readonly occurred_at: TimestampColumn;
  readonly attempts: number;
  readonly next_attempt_at: TimestampColumn | null;
  readonly published_at: TimestampColumn | null;
}

function dateOf(value: TimestampColumn): Date {
  return new Date(value);
}

function optionalDateOf(value: TimestampColumn | null): Date | undefined {
  return value === null ? undefined : dateOf(value);
}

const claimDueMessagesSql = `
  UPDATE outbox_messages
  SET next_attempt_at = ?
  WHERE id IN (
    SELECT id FROM outbox_messages
    WHERE published_at IS NULL
      AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
    ORDER BY occurred_at
    LIMIT ?
    FOR UPDATE SKIP LOCKED
  )
  RETURNING id, aggregate_id, event_type, payload, occurred_at, attempts, next_attempt_at, published_at
`;

const outcomeRowPlaceholders =
  '(?::uuid, ?::int, ?::timestamptz, ?::timestamptz)';

function saveOutcomesSql(count: number): string {
  const rows = Array.from({ length: count }, () => outcomeRowPlaceholders);

  return `
    UPDATE outbox_messages AS message
    SET attempts = outcome.attempts,
        next_attempt_at = outcome.next_attempt_at,
        published_at = outcome.published_at
    FROM (VALUES ${rows.join(', ')}) AS outcome (id, attempts, next_attempt_at, published_at)
    WHERE message.id = outcome.id
      AND message.published_at IS NULL
  `;
}

function outboxMessageFromClaimedRow(row: ClaimedOutboxRow): OutboxMessage {
  return OutboxMessage.rehydrate({
    id: row.id,
    aggregateId: row.aggregate_id,
    eventType: row.event_type,
    payload: row.payload,
    occurredAt: dateOf(row.occurred_at),
    attempts: row.attempts,
    nextAttemptAt: optionalDateOf(row.next_attempt_at),
    publishedAt: optionalDateOf(row.published_at),
  });
}

function byOccurrence(left: OutboxMessage, right: OutboxMessage): number {
  return left.occurredAt.getTime() - right.occurredAt.getTime();
}

export class MikroOrmOutboxStore extends OutboxStorePort {
  constructor(private readonly objectRelationalMapper: MikroORM) {
    super();
  }

  async claimDue(claim: OutboxClaim): Promise<OutboxMessage[]> {
    const rows = await translateTransientFailure(() =>
      this.objectRelationalMapper.em
        .fork()
        .getConnection()
        .execute<ClaimedOutboxRow[]>(claimDueMessagesSql, [
          claim.leaseUntil,
          claim.dueAt,
          claim.limit,
        ]),
    );

    return rows
      .map((row) => outboxMessageFromClaimedRow(row))
      .sort(byOccurrence);
  }

  async save(messages: readonly OutboxMessage[]): Promise<void> {
    if (messages.length === 0) {
      return;
    }

    const parameters = messages.flatMap((message) => [
      message.id,
      message.attempts,
      message.nextAttemptAt ?? null,
      message.publishedAt ?? null,
    ]);

    await translateTransientFailure(() =>
      this.objectRelationalMapper.em
        .fork()
        .getConnection()
        .execute(saveOutcomesSql(messages.length), parameters),
    );
  }
}
