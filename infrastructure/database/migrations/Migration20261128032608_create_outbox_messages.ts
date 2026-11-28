import { Migration } from '@mikro-orm/migrations';

export class Migration20261128032608_create_outbox_messages extends Migration {
  override name = 'Migration20261128032608_create_outbox_messages';

  override up(): void {
    this.addSql(`
      CREATE TABLE outbox_messages (
        id uuid PRIMARY KEY,
        aggregate_id uuid NOT NULL,
        event_type text NOT NULL,
        payload jsonb NOT NULL,
        occurred_at timestamptz NOT NULL,
        attempts integer NOT NULL DEFAULT 0,
        next_attempt_at timestamptz,
        published_at timestamptz,
        CONSTRAINT outbox_messages_attempts_not_negative CHECK (attempts >= 0),
        CONSTRAINT outbox_messages_payload_matches_envelope CHECK (
          (payload ->> 'eventId') IS NOT DISTINCT FROM id::text
          AND (payload ->> 'eventType') IS NOT DISTINCT FROM event_type
          AND (payload ->> 'aggregateId') IS NOT DISTINCT FROM aggregate_id::text
        )
      )
    `);
    this.addSql(`
      CREATE INDEX outbox_messages_pending
      ON outbox_messages (occurred_at)
      WHERE published_at IS NULL
    `);
  }

  override down(): void {
    this.addSql('DROP TABLE outbox_messages');
  }
}
