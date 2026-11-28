import { Migration } from '@mikro-orm/migrations';

export class Migration20261128032607_create_inbox_messages extends Migration {
  override name = 'Migration20261128032607_create_inbox_messages';

  override up(): void {
    this.addSql(`
      CREATE TABLE inbox_messages (
        consumer_name text NOT NULL,
        message_id text NOT NULL,
        payload_hash char(64) NOT NULL,
        received_at timestamptz NOT NULL,
        processed_at timestamptz,
        CONSTRAINT inbox_messages_primary_key PRIMARY KEY (consumer_name, message_id),
        CONSTRAINT inbox_messages_payload_hash_format CHECK (payload_hash ~ '^[0-9a-f]{64}$')
      )
    `);
  }

  override down(): void {
    this.addSql('DROP TABLE inbox_messages');
  }
}
