import { describe, expect, it } from 'bun:test';
import { Migrator } from '@mikro-orm/migrations';
import {
  createMikroOrmOptions,
  migrationsPath,
} from '../../../../infrastructure/database/mikro-orm.options.js';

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

  it('starts without entities and without warning about it', () => {
    const options = createMikroOrmOptions(database);

    expect(options.entities).toEqual([]);
    expect(options.discovery?.warnWhenNoEntities).toBe(false);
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
