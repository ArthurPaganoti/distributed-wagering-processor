import { Migration } from '@mikro-orm/migrations';

export class Migration20261128032605_create_wager_transactions extends Migration {
  override name = 'Migration20261128032605_create_wager_transactions';

  override up(): void {
    this.addSql(`
      CREATE TABLE wager_transactions (
        id uuid PRIMARY KEY,
        provider_id text NOT NULL,
        external_transaction_id text NOT NULL,
        idempotency_key text NOT NULL,
        payload_hash char(64) NOT NULL,
        wallet_id uuid NOT NULL REFERENCES wallets (id),
        player_id text NOT NULL,
        round_id text NOT NULL,
        game_id text NOT NULL,
        kind text NOT NULL,
        amount numeric(20, 2) NOT NULL,
        currency char(3) NOT NULL,
        reference_external_transaction_id text,
        reference_transaction_id uuid REFERENCES wager_transactions (id),
        status text NOT NULL,
        failure_code text,
        observed_balance numeric(20, 2),
        processed_at timestamptz,
        created_at timestamptz NOT NULL,
        CONSTRAINT wager_transactions_idempotency_key_unique UNIQUE (provider_id, idempotency_key),
        CONSTRAINT wager_transactions_external_id_unique UNIQUE (provider_id, external_transaction_id),
        CONSTRAINT wager_transactions_id_wallet_unique UNIQUE (id, wallet_id),
        CONSTRAINT wager_transactions_kind_valid CHECK (
          kind IN ('OPENING', 'BET', 'WIN', 'LOSS', 'REFUND', 'ROLLBACK')
        ),
        CONSTRAINT wager_transactions_status_valid CHECK (
          status IN ('PENDING', 'PENDING_REFERENCE', 'PROCESSED', 'REJECTED', 'FAILED')
        ),
        CONSTRAINT wager_transactions_internal_provider_only_for_opening CHECK (
          (provider_id = 'internal') = (kind = 'OPENING')
        ),
        CONSTRAINT wager_transactions_amount_valid CHECK (
          amount > 0 OR (kind = 'LOSS' AND amount = 0)
        ),
        CONSTRAINT wager_transactions_currency_format CHECK (currency ~ '^[A-Z]{3}$'),
        CONSTRAINT wager_transactions_payload_hash_format CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
        CONSTRAINT wager_transactions_reference_required CHECK (
          kind NOT IN ('REFUND', 'ROLLBACK') OR reference_external_transaction_id IS NOT NULL
        ),
        CONSTRAINT wager_transactions_reference_forbidden CHECK (
          kind NOT IN ('OPENING', 'BET') OR reference_external_transaction_id IS NULL
        ),
        CONSTRAINT wager_transactions_resolved_reference_has_external_reference CHECK (
          reference_transaction_id IS NULL OR reference_external_transaction_id IS NOT NULL
        ),
        CONSTRAINT wager_transactions_not_its_own_reference CHECK (
          reference_transaction_id IS NULL OR reference_transaction_id <> id
        ),
        CONSTRAINT wager_transactions_processed_outcome CHECK (
          (status = 'PROCESSED') = (processed_at IS NOT NULL)
          AND (status <> 'PROCESSED' OR observed_balance IS NOT NULL)
        ),
        CONSTRAINT wager_transactions_processed_reversal_resolved CHECK (
          status <> 'PROCESSED'
          OR kind NOT IN ('REFUND', 'ROLLBACK')
          OR reference_transaction_id IS NOT NULL
        ),
        CONSTRAINT wager_transactions_failure_code_valid CHECK (
          (status IN ('PENDING', 'PENDING_REFERENCE', 'PROCESSED') AND failure_code IS NULL)
          OR (
            status = 'REJECTED'
            AND failure_code IS NOT NULL
            AND failure_code IN (
              'INSUFFICIENT_FUNDS',
              'REVERSAL_WOULD_OVERDRAW',
              'REFERENCE_NOT_FOUND',
              'REFERENCE_MISMATCH',
              'REFERENCE_NOT_PROCESSED',
              'INVALID_REFERENCE_KIND',
              'ALREADY_REVERSED',
              'AMOUNT_MISMATCH',
              'CURRENCY_MISMATCH'
            )
          )
          OR (
            status = 'FAILED'
            AND failure_code IS NOT NULL
            AND failure_code = 'PROCESSING_FAILED'
          )
        ),
        CONSTRAINT wager_transactions_observed_balance_not_negative CHECK (
          observed_balance IS NULL OR observed_balance >= 0
        )
      )
    `);
    this.addSql(`
      CREATE UNIQUE INDEX wager_transactions_single_reversal
      ON wager_transactions (reference_transaction_id)
      WHERE kind IN ('REFUND', 'ROLLBACK') AND status = 'PROCESSED'
    `);
    this.addSql(`
      CREATE INDEX wager_transactions_wallet
      ON wager_transactions (wallet_id, created_at)
    `);
    this.addSql(`
      CREATE INDEX wager_transactions_pending_reference
      ON wager_transactions (created_at)
      WHERE status = 'PENDING_REFERENCE'
    `);
    this.addSql(`
      CREATE FUNCTION guard_wager_transaction_update() RETURNS trigger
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
    this.addSql(`
      CREATE TRIGGER wager_transactions_guard_update
      BEFORE UPDATE ON wager_transactions
      FOR EACH ROW EXECUTE FUNCTION guard_wager_transaction_update()
    `);
    this.addSql(`
      CREATE FUNCTION forbid_wager_transaction_removal() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'wager transactions are never deleted'
          USING ERRCODE = 'integrity_constraint_violation';
      END
      $$
    `);
    this.addSql(`
      CREATE TRIGGER wager_transactions_forbid_delete
      BEFORE DELETE ON wager_transactions
      FOR EACH ROW EXECUTE FUNCTION forbid_wager_transaction_removal()
    `);
    this.addSql(`
      CREATE TRIGGER wager_transactions_forbid_truncate
      BEFORE TRUNCATE ON wager_transactions
      FOR EACH STATEMENT EXECUTE FUNCTION forbid_wager_transaction_removal()
    `);
  }

  override down(): void {
    this.addSql('DROP TABLE wager_transactions');
    this.addSql('DROP FUNCTION forbid_wager_transaction_removal()');
    this.addSql('DROP FUNCTION guard_wager_transaction_update()');
  }
}
