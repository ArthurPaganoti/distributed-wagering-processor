import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { migrateTestDatabase } from '../../../support/migrated-test-database.js';
import {
  databaseError,
  SchemaTestDatabase,
} from '../../../support/schema-test-database.js';

const database = SchemaTestDatabase.connect();

function outboxMessage(overrides: Record<string, unknown> = {}) {
  const id = crypto.randomUUID();
  const aggregateId = crypto.randomUUID();

  return {
    id,
    aggregate_id: aggregateId,
    event_type: 'WagerTransactionProcessed',
    payload: {
      eventId: id,
      eventType: 'WagerTransactionProcessed',
      aggregateId,
      correlationId: 'correlation-1',
      occurredAt: '2026-11-28T12:00:00.000Z',
      version: 1,
      data: {},
    },
    occurred_at: new Date(),
    ...overrides,
  };
}

describe('outbox_messages table', () => {
  beforeAll(async () => {
    await migrateTestDatabase();
  });

  afterAll(async () => {
    await database.close();
  });

  it('accepts a pending event with no attempts yet', async () => {
    await database.inRolledBackTransaction(async (session) => {
      const message = await session.insert('outbox_messages', outboxMessage());

      expect(message.attempts).toBe(0);
      expect(message.published_at).toBeNull();
    });
  });

  it('refuses the same event twice', async () => {
    await database.inRolledBackTransaction(async (session) => {
      const message = outboxMessage();

      await session.insert('outbox_messages', message);

      const error = await databaseError(
        session.insert('outbox_messages', message),
      );

      expect(error.constraint).toBe('outbox_messages_pkey');
    });
  });

  it('refuses negative attempts', async () => {
    await database.inRolledBackTransaction(async (session) => {
      const error = await databaseError(
        session.insert('outbox_messages', outboxMessage({ attempts: -1 })),
      );

      expect(error.constraint).toBe('outbox_messages_attempts_not_negative');
    });
  });

  it.each([
    ['event id', 'eventId', crypto.randomUUID()],
    ['event type', 'eventType', 'WalletBalanceChanged'],
    ['aggregate id', 'aggregateId', crypto.randomUUID()],
  ])(
    'refuses a payload whose %s differs from the row',
    async (_description, field, value) => {
      await database.inRolledBackTransaction(async (session) => {
        const message = outboxMessage();

        const error = await databaseError(
          session.insert('outbox_messages', {
            ...message,
            payload: { ...message.payload, [field]: value },
          }),
        );

        expect(error.constraint).toBe(
          'outbox_messages_payload_matches_envelope',
        );
      });
    },
  );

  it.each(['eventId', 'eventType', 'aggregateId'])(
    'refuses a payload without the %s',
    async (field) => {
      await database.inRolledBackTransaction(async (session) => {
        const message = outboxMessage();
        const payload: Record<string, unknown> = { ...message.payload };

        delete payload[field];

        const error = await databaseError(
          session.insert('outbox_messages', { ...message, payload }),
        );

        expect(error.constraint).toBe(
          'outbox_messages_payload_matches_envelope',
        );
      });
    },
  );

  describe('changes after the event is recorded', () => {
    it('records the publication, the attempts and the next attempt', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const message = await session.insert(
          'outbox_messages',
          outboxMessage(),
        );

        const [updated] = await session.execute(
          'UPDATE outbox_messages SET attempts = 2, next_attempt_at = now(), published_at = now() WHERE id = $1 RETURNING *',
          [message.id],
        );

        expect(updated?.['attempts']).toBe(2);
        expect(updated?.['published_at']).not.toBeNull();
      });
    });

    it.each([
      ['payload', `payload = '{"eventId":"x"}'::jsonb`],
      ['event type', "event_type = 'WalletBalanceChanged'"],
      ['aggregate id', 'aggregate_id = gen_random_uuid()'],
      ['occurrence date', "occurred_at = occurred_at + interval '1 second'"],
    ])('refuses to change the %s', async (_description, assignment) => {
      await database.inRolledBackTransaction(async (session) => {
        const message = await session.insert(
          'outbox_messages',
          outboxMessage(),
        );

        const error = await databaseError(
          session.execute(
            `UPDATE outbox_messages SET ${assignment} WHERE id = $1`,
            [message.id],
          ),
        );

        expect(error.message).toContain('cannot change the event it carries');
      });
    });

    it.each([
      ['unpublish', 'published_at = NULL'],
      ['publish again', "published_at = published_at + interval '1 second'"],
    ])('refuses to %s a published event', async (_description, assignment) => {
      await database.inRolledBackTransaction(async (session) => {
        const message = await session.insert(
          'outbox_messages',
          outboxMessage(),
        );

        await session.execute(
          'UPDATE outbox_messages SET published_at = now() WHERE id = $1',
          [message.id],
        );

        const error = await databaseError(
          session.execute(
            `UPDATE outbox_messages SET ${assignment} WHERE id = $1`,
            [message.id],
          ),
        );

        expect(error.message).toContain('was already published');
      });
    });

    it('refuses to lose attempts', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const message = await session.insert(
          'outbox_messages',
          outboxMessage({ attempts: 3 }),
        );

        const error = await databaseError(
          session.execute(
            'UPDATE outbox_messages SET attempts = 2 WHERE id = $1',
            [message.id],
          ),
        );

        expect(error.message).toContain('cannot lose attempts');
      });
    });
  });
});
