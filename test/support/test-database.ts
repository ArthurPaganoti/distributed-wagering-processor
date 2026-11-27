import { MikroORM } from '@mikro-orm/postgresql';
import { ApplicationConfiguration } from '../../src/infrastructure/configuration/application-configuration.js';
import { createMikroOrmOptions } from '../../src/infrastructure/persistence/mikro-orm.options.js';
import { testEnvironment } from './test-environment.js';

export async function createTestObjectRelationalMapper(): Promise<MikroORM> {
  const configuration =
    ApplicationConfiguration.fromEnvironment(testEnvironment);
  const objectRelationalMapper = await MikroORM.init(
    createMikroOrmOptions(configuration.database),
  );
  await objectRelationalMapper.schema.ensureDatabase();
  return objectRelationalMapper;
}
