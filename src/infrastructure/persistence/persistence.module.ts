import { Module } from '@nestjs/common';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { PostgreSqlDriver } from '@mikro-orm/postgresql';
import { ApplicationConfiguration } from '../configuration/application-configuration.js';
import { createMikroOrmOptions } from './mikro-orm.options.js';

@Module({
  imports: [
    MikroOrmModule.forRootAsync({
      driver: PostgreSqlDriver,
      inject: [ApplicationConfiguration],
      useFactory: (configuration: ApplicationConfiguration) => ({
        ...createMikroOrmOptions(configuration.database),
        registerRequestContext: false,
      }),
    }),
  ],
})
export class PersistenceModule {}
