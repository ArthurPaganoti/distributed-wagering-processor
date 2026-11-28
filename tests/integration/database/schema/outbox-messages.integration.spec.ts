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
});
