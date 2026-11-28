import { Migration } from '@mikro-orm/migrations';

export class Migration20261128164111_guard_outbox_message_changes extends Migration {
  override name = 'Migration20261128164111_guard_outbox_message_changes';

  override up(): void {
    this.addSql(`
      CREATE FUNCTION guard_outbox_message_update() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF (NEW.id, NEW.aggregate_id, NEW.event_type, NEW.payload, NEW.occurred_at)
          IS DISTINCT FROM
           (OLD.id, OLD.aggregate_id, OLD.event_type, OLD.payload, OLD.occurred_at) THEN
          RAISE EXCEPTION 'outbox message % cannot change the event it carries', OLD.id
            USING ERRCODE = 'integrity_constraint_violation';
        END IF;
        IF OLD.published_at IS NOT NULL AND NEW.published_at IS DISTINCT FROM OLD.published_at THEN
          RAISE EXCEPTION 'outbox message % was already published', OLD.id
            USING ERRCODE = 'integrity_constraint_violation';
        END IF;
        IF NEW.attempts < OLD.attempts THEN
          RAISE EXCEPTION 'outbox message % cannot lose attempts', OLD.id
            USING ERRCODE = 'integrity_constraint_violation';
        END IF;
        RETURN NEW;
      END
      $$
    `);
    this.addSql(`
      CREATE TRIGGER outbox_messages_guard_update
      BEFORE UPDATE ON outbox_messages
      FOR EACH ROW EXECUTE FUNCTION guard_outbox_message_update()
    `);
  }

  override down(): void {
    this.addSql('DROP TRIGGER outbox_messages_guard_update ON outbox_messages');
    this.addSql('DROP FUNCTION guard_outbox_message_update()');
  }
}
