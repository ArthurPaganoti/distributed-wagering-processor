import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { migrateTestDatabase } from '../../../support/migrated-test-database.js';
import {
  databaseError,
  SchemaTestDatabase,
  validPayloadHash,
} from '../../../support/schema-test-database.js';

const database = SchemaTestDatabase.connect();

function inboxMessage(overrides: Record<string, unknown> = {}) {
  return {
    consumer_name: 'wager-transactions-consumer',
    message_id: 'message-1',
    payload_hash: validPayloadHash,
    received_at: new Date(),
    ...overrides,
  };
}

describe('inbox_messages table', () => {
  beforeAll(async () => {
    await migrateTestDatabase();
  });

  afterAll(async () => {
    await database.close();
  });

  it('accepts a received message', async () => {
    await database.inRolledBackTransaction(async (session) => {
      const message = await session.insert('inbox_messages', inboxMessage());

      expect(message.processed_at).toBeNull();
    });
  });

  it('refuses the same message twice for the same consumer', async () => {
    await database.inRolledBackTransaction(async (session) => {
      await session.insert('inbox_messages', inboxMessage());

      const error = await databaseError(
        session.insert('inbox_messages', inboxMessage()),
      );

      expect(error.constraint).toBe('inbox_messages_primary_key');
    });
  });

  it('lets a repeated message be detected without an error', async () => {
    await database.inRolledBackTransaction(async (session) => {
      await session.insert('inbox_messages', inboxMessage());

      const rows = await session.execute(
        `INSERT INTO inbox_messages (consumer_name, message_id, payload_hash, received_at)
         VALUES ('wager-transactions-consumer', 'message-1', $1, now())
         ON CONFLICT DO NOTHING
         RETURNING message_id`,
        [validPayloadHash],
      );

      expect(rows).toHaveLength(0);
    });
  });

  it('accepts the same message for another consumer', async () => {
    await database.inRolledBackTransaction(async (session) => {
      await session.insert('inbox_messages', inboxMessage());

      await session.insert(
        'inbox_messages',
        inboxMessage({ consumer_name: 'another-consumer' }),
      );
    });
  });

  it('refuses a payload hash that is not a sha 256 in hexadecimal', async () => {
    await database.inRolledBackTransaction(async (session) => {
      const error = await databaseError(
        session.insert(
          'inbox_messages',
          inboxMessage({ payload_hash: 'not-a-hash' }),
        ),
      );

      expect(error.constraint).toBe('inbox_messages_payload_hash_format');
    });
  });
});
