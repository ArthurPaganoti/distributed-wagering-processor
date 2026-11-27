import { ApplicationConfiguration } from '../configuration/application-configuration.js';
import { createMikroOrmOptions } from './mikro-orm.options.js';

export default createMikroOrmOptions(
  ApplicationConfiguration.fromEnvironment(process.env).database,
);
