import { Migrator } from '@mikro-orm/migrations';
import { defineConfig, type Options } from '@mikro-orm/postgresql';
import type { ApplicationConfiguration } from '../configuration/application-configuration.js';

export const migrationsPath = 'src/infrastructure/persistence/migrations';

export function createMikroOrmOptions(
  database: ApplicationConfiguration['database'],
): Options {
  return defineConfig({
    host: database.host,
    port: database.port,
    user: database.username,
    password: database.password,
    dbName: database.databaseName,
    entities: [],
    discovery: { warnWhenNoEntities: false },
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
