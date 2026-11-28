import { Migration } from '@mikro-orm/migrations';

export class Migration20261128032604_create_wallets extends Migration {
  override name = 'Migration20261128032604_create_wallets';

  override up(): void {
    this.addSql(`
      CREATE TABLE wallets (
        id uuid PRIMARY KEY,
        player_id text NOT NULL,
        currency char(3) NOT NULL,
        balance numeric(20, 2) NOT NULL,
        version integer NOT NULL,
        created_at timestamptz NOT NULL,
        updated_at timestamptz NOT NULL,
        CONSTRAINT wallets_player_currency_unique UNIQUE (player_id, currency),
        CONSTRAINT wallets_id_currency_unique UNIQUE (id, currency),
        CONSTRAINT wallets_balance_not_negative CHECK (balance >= 0),
        CONSTRAINT wallets_version_positive CHECK (version >= 1),
        CONSTRAINT wallets_currency_format CHECK (currency ~ '^[A-Z]{3}$')
      )
    `);
    this.addSql(`
      CREATE FUNCTION guard_wallet_insert() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.version <> 1 THEN
          RAISE EXCEPTION 'wallet % must be created at version 1, not %', NEW.id, NEW.version
            USING ERRCODE = 'integrity_constraint_violation';
        END IF;
        RETURN NEW;
      END
      $$
    `);
    this.addSql(`
      CREATE TRIGGER wallets_guard_insert
      BEFORE INSERT ON wallets
      FOR EACH ROW EXECUTE FUNCTION guard_wallet_insert()
    `);
    this.addSql(`
      CREATE FUNCTION guard_wallet_update() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.id <> OLD.id
          OR NEW.player_id <> OLD.player_id
          OR NEW.currency <> OLD.currency
          OR NEW.created_at <> OLD.created_at THEN
          RAISE EXCEPTION 'wallet % cannot change its id, player, currency or creation date', OLD.id
            USING ERRCODE = 'integrity_constraint_violation';
        END IF;
        IF NEW.balance <> OLD.balance AND NEW.version <> OLD.version + 1 THEN
          RAISE EXCEPTION 'wallet % must move from version % to % when its balance changes', OLD.id, OLD.version, OLD.version + 1
            USING ERRCODE = 'integrity_constraint_violation';
        END IF;
        IF NEW.balance = OLD.balance AND NEW.version <> OLD.version THEN
          RAISE EXCEPTION 'wallet % cannot change its version without changing its balance', OLD.id
            USING ERRCODE = 'integrity_constraint_violation';
        END IF;
        RETURN NEW;
      END
      $$
    `);
    this.addSql(`
      CREATE TRIGGER wallets_guard_update
      BEFORE UPDATE ON wallets
      FOR EACH ROW EXECUTE FUNCTION guard_wallet_update()
    `);
    this.addSql(`
      CREATE FUNCTION forbid_wallet_removal() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'wallets are never deleted'
          USING ERRCODE = 'integrity_constraint_violation';
      END
      $$
    `);
    this.addSql(`
      CREATE TRIGGER wallets_forbid_delete
      BEFORE DELETE ON wallets
      FOR EACH ROW EXECUTE FUNCTION forbid_wallet_removal()
    `);
    this.addSql(`
      CREATE TRIGGER wallets_forbid_truncate
      BEFORE TRUNCATE ON wallets
      FOR EACH STATEMENT EXECUTE FUNCTION forbid_wallet_removal()
    `);
  }

  override down(): void {
    this.addSql('DROP TABLE wallets');
    this.addSql('DROP FUNCTION forbid_wallet_removal()');
    this.addSql('DROP FUNCTION guard_wallet_update()');
    this.addSql('DROP FUNCTION guard_wallet_insert()');
  }
}
