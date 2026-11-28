import { Migration } from '@mikro-orm/migrations';

export class Migration20261128175831_add_pending_reference_attempts extends Migration {
  override name = 'Migration20261128175831_add_pending_reference_attempts';

  override up(): void {
    this.addSql(`
      ALTER TABLE wager_transactions
        ADD COLUMN reference_attempts integer NOT NULL DEFAULT 0,
        ADD COLUMN next_reference_attempt_at timestamptz,
        ADD CONSTRAINT wager_transactions_reference_attempts_not_negative CHECK (reference_attempts >= 0),
        ADD CONSTRAINT wager_transactions_reference_attempts_only_with_reference CHECK (
          reference_external_transaction_id IS NOT NULL
          OR (reference_attempts = 0 AND next_reference_attempt_at IS NULL)
        ),
        ADD CONSTRAINT wager_transactions_next_reference_attempt_only_while_pending CHECK (
          status = 'PENDING_REFERENCE' OR next_reference_attempt_at IS NULL
        )
    `);
    this.addSql('DROP INDEX wager_transactions_pending_reference');
    this.addSql(`
      CREATE INDEX wager_transactions_pending_reference
      ON wager_transactions (next_reference_attempt_at NULLS FIRST, created_at)
      WHERE status = 'PENDING_REFERENCE'
    `);
    this.addSql(`
      CREATE OR REPLACE FUNCTION guard_wager_transaction_update() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.status IN ('PROCESSED', 'REJECTED', 'FAILED') THEN
          RAISE EXCEPTION 'wager transaction % is % and can no longer change', OLD.id, OLD.status
            USING ERRCODE = 'integrity_constraint_violation';
        END IF;
        IF OLD.status = 'PENDING_REFERENCE' AND NEW.status = 'PENDING' THEN
          RAISE EXCEPTION 'wager transaction % cannot go back from PENDING_REFERENCE to PENDING', OLD.id
            USING ERRCODE = 'integrity_constraint_violation';
        END IF;
        IF (NEW.id, NEW.provider_id, NEW.external_transaction_id, NEW.idempotency_key, NEW.payload_hash,
            NEW.wallet_id, NEW.player_id, NEW.round_id, NEW.game_id, NEW.kind, NEW.amount, NEW.currency,
            NEW.reference_external_transaction_id, NEW.created_at)
          IS DISTINCT FROM
           (OLD.id, OLD.provider_id, OLD.external_transaction_id, OLD.idempotency_key, OLD.payload_hash,
            OLD.wallet_id, OLD.player_id, OLD.round_id, OLD.game_id, OLD.kind, OLD.amount, OLD.currency,
            OLD.reference_external_transaction_id, OLD.created_at) THEN
          RAISE EXCEPTION 'wager transaction % cannot change what the provider sent', OLD.id
            USING ERRCODE = 'integrity_constraint_violation';
        END IF;
        IF NEW.reference_attempts < OLD.reference_attempts THEN
          RAISE EXCEPTION 'wager transaction % cannot lose reference attempts', OLD.id
            USING ERRCODE = 'integrity_constraint_violation';
        END IF;
        RETURN NEW;
      END
      $$
    `);
  }

  override down(): void {
    this.addSql(`
      CREATE OR REPLACE FUNCTION guard_wager_transaction_update() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.status IN ('PROCESSED', 'REJECTED', 'FAILED') THEN
          RAISE EXCEPTION 'wager transaction % is % and can no longer change', OLD.id, OLD.status
            USING ERRCODE = 'integrity_constraint_violation';
        END IF;
        IF OLD.status = 'PENDING_REFERENCE' AND NEW.status = 'PENDING' THEN
          RAISE EXCEPTION 'wager transaction % cannot go back from PENDING_REFERENCE to PENDING', OLD.id
            USING ERRCODE = 'integrity_constraint_violation';
        END IF;
        IF (NEW.id, NEW.provider_id, NEW.external_transaction_id, NEW.idempotency_key, NEW.payload_hash,
            NEW.wallet_id, NEW.player_id, NEW.round_id, NEW.game_id, NEW.kind, NEW.amount, NEW.currency,
            NEW.reference_external_transaction_id, NEW.created_at)
          IS DISTINCT FROM
           (OLD.id, OLD.provider_id, OLD.external_transaction_id, OLD.idempotency_key, OLD.payload_hash,
            OLD.wallet_id, OLD.player_id, OLD.round_id, OLD.game_id, OLD.kind, OLD.amount, OLD.currency,
            OLD.reference_external_transaction_id, OLD.created_at) THEN
          RAISE EXCEPTION 'wager transaction % cannot change what the provider sent', OLD.id
            USING ERRCODE = 'integrity_constraint_violation';
        END IF;
        RETURN NEW;
      END
      $$
    `);
    this.addSql('DROP INDEX wager_transactions_pending_reference');
    this.addSql(`
      CREATE INDEX wager_transactions_pending_reference
      ON wager_transactions (created_at)
      WHERE status = 'PENDING_REFERENCE'
    `);
    this.addSql(`
      ALTER TABLE wager_transactions
        DROP CONSTRAINT wager_transactions_next_reference_attempt_only_while_pending,
        DROP CONSTRAINT wager_transactions_reference_attempts_only_with_reference,
        DROP CONSTRAINT wager_transactions_reference_attempts_not_negative,
        DROP COLUMN next_reference_attempt_at,
        DROP COLUMN reference_attempts
    `);
  }
}
