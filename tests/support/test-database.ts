import { MikroORM } from '@mikro-orm/postgresql';
import { DatabaseConfiguration } from '../../infrastructure/configuration/database/database-configuration.js';
import { createMikroOrmOptions } from '../../infrastructure/database/mikro-orm.options.js';
import { testEnvironment } from './test-environment.js';

export async function createTestObjectRelationalMapper(): Promise<MikroORM> {
  const objectRelationalMapper = await MikroORM.init(
    createMikroOrmOptions(
      DatabaseConfiguration.fromEnvironment(testEnvironment),
    ),
  );

  await objectRelationalMapper.schema.ensureDatabase();

  return objectRelationalMapper;
}
