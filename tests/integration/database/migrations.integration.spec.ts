import { readdirSync } from 'node:fs';
import type { MikroORM } from '@mikro-orm/postgresql';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'bun:test';
import { migrationsPath } from '../../../infrastructure/database/mikro-orm.options.js';
import { createTestObjectRelationalMapper } from '../../support/test-database.js';

function migrationNamesInFolder(): string[] {
  return readdirSync(migrationsPath)
    .filter((fileName) => fileName.endsWith('.ts'))
    .filter((fileName) => !fileName.endsWith('.spec.ts'))
    .map((fileName) => fileName.replace(/\.ts$/, ''))
    .sort();
}

async function databaseTimezoneSetting(
  objectRelationalMapper: MikroORM,
): Promise<string[]> {
  const rows = await objectRelationalMapper.em.getConnection().execute<
    { setconfig: string[] }[]
  >(`
    SELECT setconfig
    FROM pg_db_role_setting
    WHERE setrole = 0
      AND setdatabase = (SELECT oid FROM pg_database WHERE datname = current_database())
  `);

  return rows.flatMap((row) => row.setconfig);
}

describe('Database migrations', () => {
  let objectRelationalMapper: MikroORM;

  beforeAll(async () => {
    objectRelationalMapper = await createTestObjectRelationalMapper();
  });

  beforeEach(async () => {
    await objectRelationalMapper.migrator.down({ to: 0 });
  });

  afterAll(async () => {
    await objectRelationalMapper.migrator.up();
    await objectRelationalMapper.close(true);
  });

  it('discovers every migration file in the migrations folder', async () => {
    const pendingMigrations =
      await objectRelationalMapper.migrator.getPending();

    expect(pendingMigrations.map((migration) => migration.name).sort()).toEqual(
      migrationNamesInFolder(),
    );
  });

  it('applies every pending migration', async () => {
    await objectRelationalMapper.migrator.up();

    const executedMigrations =
      await objectRelationalMapper.migrator.getExecuted();
    const pendingMigrations =
      await objectRelationalMapper.migrator.getPending();

    expect(
      executedMigrations.map((migration) => migration.name).sort(),
    ).toEqual(migrationNamesInFolder());
    expect(pendingMigrations).toHaveLength(0);
  });

  it('does nothing when there is no pending migration', async () => {
    await objectRelationalMapper.migrator.up();

    const appliedOnSecondRun = await objectRelationalMapper.migrator.up();

    expect(appliedOnSecondRun).toHaveLength(0);
  });

  it('reverts every migration back to an empty history', async () => {
    await objectRelationalMapper.migrator.up();

    await objectRelationalMapper.migrator.down({ to: 0 });

    const executedMigrations =
      await objectRelationalMapper.migrator.getExecuted();

    expect(executedMigrations).toHaveLength(0);
  });

  it('applies every migration again after reverting them', async () => {
    await objectRelationalMapper.migrator.up();
    await objectRelationalMapper.migrator.down({ to: 0 });

    await objectRelationalMapper.migrator.up();

    const executedMigrations =
      await objectRelationalMapper.migrator.getExecuted();

    expect(
      executedMigrations.map((migration) => migration.name).sort(),
    ).toEqual(migrationNamesInFolder());
  });

  describe('set database timezone migration', () => {
    it('sets the database timezone to utc', async () => {
      await objectRelationalMapper.migrator.up();

      expect(await databaseTimezoneSetting(objectRelationalMapper)).toContain(
        'TimeZone=UTC',
      );
    });

    it('removes the database timezone setting when reverted', async () => {
      await objectRelationalMapper.migrator.up();

      await objectRelationalMapper.migrator.down({ to: 0 });

      expect(
        await databaseTimezoneSetting(objectRelationalMapper),
      ).not.toContain('TimeZone=UTC');
    });
  });

  describe('add wallet owner mismatch code migration', () => {
    const previousMigration = 'Migration20261128032608_create_outbox_messages';

    async function insertRejectedTransaction(): Promise<void> {
      const connection = objectRelationalMapper.em.getConnection();
      const walletId = crypto.randomUUID();

      await connection.execute(
        `INSERT INTO wallets (id, player_id, currency, balance, version, created_at, updated_at)
         VALUES (?, ?, 'BRL', 0, 1, now(), now())`,
        [walletId, `player-${walletId}`],
      );
      await connection.execute(
        `INSERT INTO wager_transactions (
           id, provider_id, external_transaction_id, idempotency_key, payload_hash, wallet_id,
           player_id, round_id, game_id, kind, amount, currency, status, failure_code, created_at
         ) VALUES (?, 'provider-a', ?, ?, ?, ?, 'player-2', 'round-1', 'game-1', 'BET', 10, 'BRL',
           'REJECTED', 'WALLET_OWNER_MISMATCH', now())`,
        [
          crypto.randomUUID(),
          `external-${walletId}`,
          `provider-a:external-${walletId}`,
          'a'.repeat(64),
          walletId,
        ],
      );
    }

    it('accepts a rejection for a wallet owned by another player', async () => {
      await objectRelationalMapper.migrator.up();

      await insertRejectedTransaction();

      const rows = await objectRelationalMapper.em
        .getConnection()
        .execute<{ total: number }[]>(
          "SELECT count(*)::int AS total FROM wager_transactions WHERE failure_code = 'WALLET_OWNER_MISMATCH'",
        );

      expect(rows[0]?.total).toBe(1);
    });

    it('refuses the code again once reverted', async () => {
      await objectRelationalMapper.migrator.up();
      await objectRelationalMapper.migrator.down({ to: previousMigration });

      const error = await insertRejectedTransaction().then(
        () => undefined,
        (failure: unknown) => failure,
      );

      expect(String(error)).toContain('wager_transactions_failure_code_valid');
    });

    it('reverts even when a transaction already uses the code', async () => {
      await objectRelationalMapper.migrator.up();
      await insertRejectedTransaction();

      await objectRelationalMapper.migrator.down({ to: previousMigration });

      const executedMigrations =
        await objectRelationalMapper.migrator.getExecuted();

      expect(
        executedMigrations.map((migration) => migration.name),
      ).not.toContain('Migration20261128130023_add_wallet_owner_mismatch_code');
    });
  });

  describe('add pending reference attempts migration', () => {
    const migrationName =
      'Migration20261128175831_add_pending_reference_attempts';
    const previousMigration =
      'Migration20261128164111_guard_outbox_message_changes';

    async function insertWaitingRefund(
      extraColumns: Readonly<Record<string, number>> = {},
    ): Promise<string> {
      const connection = objectRelationalMapper.em.getConnection();
      const walletId = crypto.randomUUID();
      const transactionId = crypto.randomUUID();
      const extraNames = Object.keys(extraColumns)
        .map((name) => `, ${name}`)
        .join('');
      const extraPlaceholders = Object.keys(extraColumns)
        .map(() => ', ?')
        .join('');

      await connection.execute(
        `INSERT INTO wallets (id, player_id, currency, balance, version, created_at, updated_at)
         VALUES (?, ?, 'BRL', 0, 1, now(), now())`,
        [walletId, `player-${walletId}`],
      );
      await connection.execute(
        `INSERT INTO wager_transactions (
           id, provider_id, external_transaction_id, idempotency_key, payload_hash, wallet_id,
           player_id, round_id, game_id, kind, amount, currency, reference_external_transaction_id,
           status, created_at${extraNames}
         ) VALUES (?, 'provider-a', ?, ?, ?, ?, 'player-1', 'round-1', 'game-1', 'REFUND', 10, 'BRL',
           'missing-bet', 'PENDING_REFERENCE', now()${extraPlaceholders})`,
        [
          transactionId,
          `external-${transactionId}`,
          `provider-a:external-${transactionId}`,
          'a'.repeat(64),
          walletId,
          ...Object.values(extraColumns),
        ],
      );

      return transactionId;
    }

    async function attemptColumns(): Promise<string[]> {
      const rows = await objectRelationalMapper.em
        .getConnection()
        .execute<{ column_name: string }[]>(
          "SELECT column_name FROM information_schema.columns WHERE table_name = 'wager_transactions' AND column_name LIKE '%reference_attempt%' ORDER BY column_name",
        );

      return rows.map((row) => row.column_name);
    }

    it('adds the attempts and the next attempt, starting with no attempt', async () => {
      await objectRelationalMapper.migrator.up();

      const transactionId = await insertWaitingRefund();
      const [row] = await objectRelationalMapper.em.getConnection().execute<
        {
          reference_attempts: number;
          next_reference_attempt_at: Date | null;
        }[]
      >('SELECT reference_attempts, next_reference_attempt_at FROM wager_transactions WHERE id = ?', [transactionId]);

      expect(await attemptColumns()).toEqual([
        'next_reference_attempt_at',
        'reference_attempts',
      ]);
      expect(row?.reference_attempts).toBe(0);
      expect(row?.next_reference_attempt_at).toBeNull();
    });

    it('removes the columns and keeps the original guard once reverted', async () => {
      await objectRelationalMapper.migrator.up();
      await objectRelationalMapper.migrator.down({ to: previousMigration });

      const transactionId = await insertWaitingRefund();
      const connection = objectRelationalMapper.em.getConnection();

      await connection.execute(
        "UPDATE wager_transactions SET status = 'REJECTED', failure_code = 'REFERENCE_NOT_FOUND' WHERE id = ?",
        [transactionId],
      );

      const error = await connection
        .execute(
          "UPDATE wager_transactions SET failure_code = 'AMOUNT_MISMATCH' WHERE id = ?",
          [transactionId],
        )
        .then(
          () => undefined,
          (failure: unknown) => failure,
        );

      expect(await attemptColumns()).toEqual([]);
      expect(String(error)).toContain('can no longer change');
    });

    it('reverts even when transactions already have attempts', async () => {
      await objectRelationalMapper.migrator.up();
      await insertWaitingRefund({ reference_attempts: 4 });

      await objectRelationalMapper.migrator.down({ to: previousMigration });

      const executedMigrations =
        await objectRelationalMapper.migrator.getExecuted();

      expect(
        executedMigrations.map((migration) => migration.name),
      ).not.toContain(migrationName);
    });
  });

  describe('add amount out of range code migration', () => {
    const migrationName =
      'Migration20261128182808_add_amount_out_of_range_code';
    const previousMigration =
      'Migration20261128175831_add_pending_reference_attempts';

    async function insertOutOfRangeRejection(): Promise<void> {
      const connection = objectRelationalMapper.em.getConnection();
      const walletId = crypto.randomUUID();

      await connection.execute(
        `INSERT INTO wallets (id, player_id, currency, balance, version, created_at, updated_at)
         VALUES (?, ?, 'BRL', 0, 1, now(), now())`,
        [walletId, `player-${walletId}`],
      );
      await connection.execute(
        `INSERT INTO wager_transactions (
           id, provider_id, external_transaction_id, idempotency_key, payload_hash, wallet_id,
           player_id, round_id, game_id, kind, amount, currency, reference_external_transaction_id,
           status, failure_code, created_at
         ) VALUES (?, 'provider-a', ?, ?, ?, ?, 'player-1', 'round-1', 'game-1', 'WIN', 10, 'BRL',
           'bet-1', 'REJECTED', 'AMOUNT_OUT_OF_RANGE', now())`,
        [
          crypto.randomUUID(),
          `external-${walletId}`,
          `provider-a:external-${walletId}`,
          'a'.repeat(64),
          walletId,
        ],
      );
    }

    it('accepts a rejection for a credit beyond the largest balance', async () => {
      await objectRelationalMapper.migrator.up();

      await insertOutOfRangeRejection();

      const rows = await objectRelationalMapper.em
        .getConnection()
        .execute<{ total: number }[]>(
          "SELECT count(*)::int AS total FROM wager_transactions WHERE failure_code = 'AMOUNT_OUT_OF_RANGE'",
        );

      expect(rows[0]?.total).toBe(1);
    });

    it('refuses the code again once reverted', async () => {
      await objectRelationalMapper.migrator.up();
      await objectRelationalMapper.migrator.down({ to: previousMigration });

      const error = await insertOutOfRangeRejection().then(
        () => undefined,
        (failure: unknown) => failure,
      );

      expect(String(error)).toContain('wager_transactions_failure_code_valid');
    });

    it('reverts even when a transaction already uses the code', async () => {
      await objectRelationalMapper.migrator.up();
      await insertOutOfRangeRejection();

      await objectRelationalMapper.migrator.down({ to: previousMigration });

      const executedMigrations =
        await objectRelationalMapper.migrator.getExecuted();

      expect(
        executedMigrations.map((migration) => migration.name),
      ).not.toContain(migrationName);
    });
  });
});
