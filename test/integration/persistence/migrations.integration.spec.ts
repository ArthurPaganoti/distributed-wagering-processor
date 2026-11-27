import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'bun:test';
import { readdirSync } from 'node:fs';
import type { MikroORM } from '@mikro-orm/postgresql';
import { migrationsPath } from '../../../src/infrastructure/persistence/mikro-orm.options.js';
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
});
