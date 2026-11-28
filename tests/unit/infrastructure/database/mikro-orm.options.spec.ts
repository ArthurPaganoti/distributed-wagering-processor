import { Migrator } from '@mikro-orm/migrations';
import { describe, expect, it } from 'bun:test';
import {
  createMikroOrmOptions,
  migrationsPath,
} from '../../../../infrastructure/database/mikro-orm.options.js';
import { InboxMessageRecord } from '../../../../infrastructure/database/records/inbox-message.record.js';
import { OutboxMessageRecord } from '../../../../infrastructure/database/records/outbox-message.record.js';
import { WagerTransactionRecord } from '../../../../infrastructure/database/records/wager-transaction.record.js';
import { WalletLedgerEntryRecord } from '../../../../infrastructure/database/records/wallet-ledger-entry.record.js';
import { WalletRecord } from '../../../../infrastructure/database/records/wallet.record.js';

const database = {
  host: 'database-host',
  port: 6543,
  username: 'database-user',
  password: 'database-password',
  databaseName: 'database-name',
};

describe('createMikroOrmOptions', () => {
  it('maps the database connection settings', () => {
    const options = createMikroOrmOptions(database);

    expect(options.host).toBe('database-host');
    expect(options.port).toBe(6543);
    expect(options.user).toBe('database-user');
    expect(options.password).toBe('database-password');
    expect(options.dbName).toBe('database-name');
  });

  it('stores dates in utc', () => {
    const options = createMikroOrmOptions(database);

    expect(options.forceUtcTimezone).toBe(true);
  });

  it('registers the migrator extension', () => {
    const options = createMikroOrmOptions(database);

    expect(options.extensions).toEqual([Migrator]);
  });

  it('maps every table the application writes to', () => {
    const options = createMikroOrmOptions(database);

    expect(options.entities).toEqual([
      WalletRecord,
      WagerTransactionRecord,
      WalletLedgerEntryRecord,
      OutboxMessageRecord,
      InboxMessageRecord,
    ]);
  });

  it('reads typescript migrations from the migrations folder', () => {
    const options = createMikroOrmOptions(database);

    expect(options.preferTs).toBe(true);
    expect(options.migrations?.path).toBe(migrationsPath);
    expect(options.migrations?.pathTs).toBe(migrationsPath);
    expect(options.migrations?.glob).toBe('!(*.spec|*.d).ts');
    expect(options.migrations?.emit).toBe('ts');
  });

  it('runs migrations inside a single transaction and keeps their history in its own table', () => {
    const options = createMikroOrmOptions(database);

    expect(options.migrations?.tableName).toBe('schema_migrations');
    expect(options.migrations?.transactional).toBe(true);
    expect(options.migrations?.allOrNothing).toBe(true);
  });

  it('does not keep schema snapshots because migrations are written by hand', () => {
    const options = createMikroOrmOptions(database);

    expect(options.migrations?.snapshot).toBe(false);
  });
});
