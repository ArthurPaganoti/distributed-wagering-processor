import { DatabaseConfiguration } from '../configuration/database/database-configuration.js';
import { createMikroOrmOptions } from './mikro-orm.options.js';

export default createMikroOrmOptions(
  DatabaseConfiguration.fromEnvironment(process.env),
);
