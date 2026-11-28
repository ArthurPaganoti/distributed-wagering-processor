import { Migrator } from '@mikro-orm/migrations';
import { defineConfig, type Options } from '@mikro-orm/postgresql';
import type { DatabaseConfiguration } from '../configuration/database/database-configuration.js';
import { OutboxMessageRecord } from './records/outbox-message.record.js';
import { WagerTransactionRecord } from './records/wager-transaction.record.js';
import { WalletRecord } from './records/wallet.record.js';
import { WalletLedgerEntryRecord } from './records/wallet-ledger-entry.record.js';

export const migrationsPath = 'infrastructure/database/migrations';

export function createMikroOrmOptions(
  database: DatabaseConfiguration,
): Options {
  return defineConfig({
    host: database.host,
    port: database.port,
    user: database.username,
    password: database.password,
    dbName: database.databaseName,
    entities: [
      WalletRecord,
      WagerTransactionRecord,
      WalletLedgerEntryRecord,
      OutboxMessageRecord,
    ],
    forceUtcTimezone: true,
    preferTs: true,
    extensions: [Migrator],
    migrations: {
      tableName: 'schema_migrations',
      path: migrationsPath,
      pathTs: migrationsPath,
      glob: '!(*.spec|*.d).ts',
      transactional: true,
      allOrNothing: true,
      snapshot: false,
      emit: 'ts',
    },
  });
}
