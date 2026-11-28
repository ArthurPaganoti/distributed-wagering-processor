import { Migration } from '@mikro-orm/migrations';

export class Migration20261128032606_create_wallet_ledger_entries extends Migration {
  override name = 'Migration20261128032606_create_wallet_ledger_entries';

  override up(): void {
    this.addSql(`
      CREATE TABLE wallet_ledger_entries (
        id uuid PRIMARY KEY,
        wallet_id uuid NOT NULL,
        transaction_id uuid NOT NULL,
        direction text NOT NULL,
        amount numeric(20, 2) NOT NULL,
        currency char(3) NOT NULL,
        balance_before numeric(20, 2) NOT NULL,
        balance_after numeric(20, 2) NOT NULL,
        wallet_version integer NOT NULL,
        created_at timestamptz NOT NULL,
        CONSTRAINT wallet_ledger_entries_wallet_currency_foreign_key
          FOREIGN KEY (wallet_id, currency) REFERENCES wallets (id, currency),
        CONSTRAINT wallet_ledger_entries_transaction_wallet_foreign_key
          FOREIGN KEY (transaction_id, wallet_id) REFERENCES wager_transactions (id, wallet_id),
        CONSTRAINT wallet_ledger_entries_one_per_transaction UNIQUE (wallet_id, transaction_id),
        CONSTRAINT wallet_ledger_entries_one_per_version UNIQUE (wallet_id, wallet_version),
        CONSTRAINT wallet_ledger_entries_direction_valid CHECK (direction IN ('DEBIT', 'CREDIT')),
        CONSTRAINT wallet_ledger_entries_amount_positive CHECK (amount > 0),
        CONSTRAINT wallet_ledger_entries_balances_not_negative CHECK (
          balance_before >= 0 AND balance_after >= 0
        ),
        CONSTRAINT wallet_ledger_entries_balanced CHECK (
          (direction = 'CREDIT' AND balance_after = balance_before + amount)
          OR (direction = 'DEBIT' AND balance_after = balance_before - amount)
        ),
        CONSTRAINT wallet_ledger_entries_wallet_version_positive CHECK (wallet_version >= 1)
      )
    `);
    this.addSql(`
      CREATE INDEX wallet_ledger_entries_transaction
      ON wallet_ledger_entries (transaction_id)
    `);
    this.addSql(`
      CREATE FUNCTION forbid_ledger_entry_change() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'ledger entries are never changed or deleted'
          USING ERRCODE = 'integrity_constraint_violation';
      END
      $$
    `);
    this.addSql(`
      CREATE TRIGGER wallet_ledger_entries_forbid_change
      BEFORE UPDATE OR DELETE ON wallet_ledger_entries
      FOR EACH ROW EXECUTE FUNCTION forbid_ledger_entry_change()
    `);
    this.addSql(`
      CREATE TRIGGER wallet_ledger_entries_forbid_truncate
      BEFORE TRUNCATE ON wallet_ledger_entries
      FOR EACH STATEMENT EXECUTE FUNCTION forbid_ledger_entry_change()
    `);
    this.addSql(`
      CREATE FUNCTION guard_ledger_entry_chain() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        previous_balance_after numeric(20, 2);
      BEGIN
        SELECT balance_after INTO previous_balance_after
        FROM wallet_ledger_entries
        WHERE wallet_id = NEW.wallet_id AND wallet_version = NEW.wallet_version - 1;
        IF FOUND THEN
          IF previous_balance_after <> NEW.balance_before THEN
            RAISE EXCEPTION 'ledger entry % starts at % but the previous entry ended at %', NEW.id, NEW.balance_before, previous_balance_after
              USING ERRCODE = 'integrity_constraint_violation';
          END IF;
        ELSIF NEW.balance_before <> 0
          OR NEW.wallet_version > 2
          OR EXISTS (SELECT 1 FROM wallet_ledger_entries WHERE wallet_id = NEW.wallet_id) THEN
          RAISE EXCEPTION 'ledger entry % does not continue the ledger of wallet %', NEW.id, NEW.wallet_id
            USING ERRCODE = 'integrity_constraint_violation';
        END IF;
        RETURN NEW;
      END
      $$
    `);
    this.addSql(`
      CREATE TRIGGER wallet_ledger_entries_guard_chain
      BEFORE INSERT ON wallet_ledger_entries
      FOR EACH ROW EXECUTE FUNCTION guard_ledger_entry_chain()
    `);
    this.addSql(`
      CREATE FUNCTION assert_ledger_entry_matches_transaction() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        transaction_row wager_transactions%ROWTYPE;
        wallet_row wallets%ROWTYPE;
      BEGIN
        SELECT * INTO transaction_row FROM wager_transactions WHERE id = NEW.transaction_id;
        IF transaction_row.status <> 'PROCESSED'
          OR transaction_row.kind = 'LOSS'
          OR transaction_row.amount <> NEW.amount
          OR transaction_row.currency <> NEW.currency THEN
          RAISE EXCEPTION 'ledger entry % does not match a processed transaction that moves the balance', NEW.id
            USING ERRCODE = 'integrity_constraint_violation';
        END IF;
        SELECT * INTO wallet_row FROM wallets WHERE id = NEW.wallet_id;
        IF wallet_row.version < NEW.wallet_version
          OR (wallet_row.version = NEW.wallet_version AND wallet_row.balance <> NEW.balance_after) THEN
          RAISE EXCEPTION 'ledger entry % is ahead of wallet %', NEW.id, NEW.wallet_id
            USING ERRCODE = 'integrity_constraint_violation';
        END IF;
        RETURN NULL;
      END
      $$
    `);
    this.addSql(`
      CREATE CONSTRAINT TRIGGER wallet_ledger_entries_match_transaction
      AFTER INSERT ON wallet_ledger_entries
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION assert_ledger_entry_matches_transaction()
    `);
    this.addSql(`
      CREATE FUNCTION assert_wallet_balance_matches_ledger() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        wallet_row wallets%ROWTYPE;
      BEGIN
        SELECT * INTO wallet_row FROM wallets WHERE id = NEW.id;
        IF wallet_row.version = 1 AND wallet_row.balance = 0 THEN
          RETURN NULL;
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM wallet_ledger_entries
          WHERE wallet_id = wallet_row.id
            AND wallet_version = wallet_row.version
            AND balance_after = wallet_row.balance
        ) OR EXISTS (
          SELECT 1 FROM wallet_ledger_entries
          WHERE wallet_id = wallet_row.id AND wallet_version > wallet_row.version
        ) THEN
          RAISE EXCEPTION 'wallet % has balance % at version % without the matching ledger entry', wallet_row.id, wallet_row.balance, wallet_row.version
            USING ERRCODE = 'integrity_constraint_violation';
        END IF;
        RETURN NULL;
      END
      $$
    `);
    this.addSql(`
      CREATE CONSTRAINT TRIGGER wallets_balance_matches_ledger
      AFTER INSERT OR UPDATE ON wallets
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION assert_wallet_balance_matches_ledger()
    `);
    this.addSql(`
      CREATE FUNCTION assert_processed_transaction_has_ledger_entry() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        transaction_row wager_transactions%ROWTYPE;
        has_ledger_entry boolean;
      BEGIN
        SELECT * INTO transaction_row FROM wager_transactions WHERE id = NEW.id;
        SELECT EXISTS (
          SELECT 1 FROM wallet_ledger_entries WHERE transaction_id = transaction_row.id
        ) INTO has_ledger_entry;
        IF (transaction_row.status = 'PROCESSED' AND transaction_row.kind <> 'LOSS') <> has_ledger_entry THEN
          RAISE EXCEPTION 'wager transaction % is % and its ledger entry does not match', transaction_row.id, transaction_row.status
            USING ERRCODE = 'integrity_constraint_violation';
        END IF;
        RETURN NULL;
      END
      $$
    `);
    this.addSql(`
      CREATE CONSTRAINT TRIGGER wager_transactions_match_ledger
      AFTER INSERT OR UPDATE ON wager_transactions
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION assert_processed_transaction_has_ledger_entry()
    `);
  }

  override down(): void {
    this.addSql(
      'DROP TRIGGER wager_transactions_match_ledger ON wager_transactions',
    );
    this.addSql('DROP TRIGGER wallets_balance_matches_ledger ON wallets');
    this.addSql('DROP TABLE wallet_ledger_entries');
    this.addSql(
      'DROP FUNCTION assert_processed_transaction_has_ledger_entry()',
    );
    this.addSql('DROP FUNCTION assert_wallet_balance_matches_ledger()');
    this.addSql('DROP FUNCTION assert_ledger_entry_matches_transaction()');
    this.addSql('DROP FUNCTION guard_ledger_entry_chain()');
    this.addSql('DROP FUNCTION forbid_ledger_entry_change()');
  }
}
