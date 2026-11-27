import { Module } from '@nestjs/common';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { PostgreSqlDriver } from '@mikro-orm/postgresql';
import { DatabaseConfiguration } from '../configuration/database/database-configuration.js';
import { createMikroOrmOptions } from './mikro-orm.options.js';

@Module({
  imports: [
    MikroOrmModule.forRootAsync({
      driver: PostgreSqlDriver,
      inject: [DatabaseConfiguration],
      useFactory: (configuration: DatabaseConfiguration) => ({
        ...createMikroOrmOptions(configuration),
        registerRequestContext: false,
      }),
    }),
  ],
})
export class DatabaseModule {}
