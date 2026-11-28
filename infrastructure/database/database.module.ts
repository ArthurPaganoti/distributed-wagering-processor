import { Module } from '@nestjs/common';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { MikroORM, PostgreSqlDriver } from '@mikro-orm/postgresql';
import { WageringUnitOfWorkPort } from '../../src/modules/wagering/application/ports/wagering-unit-of-work.port.js';
import { DatabaseConfiguration } from '../configuration/database/database-configuration.js';
import { MikroOrmWageringUnitOfWork } from './mikro-orm-wagering-unit-of-work.js';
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
  providers: [
    {
      provide: WageringUnitOfWorkPort,
      inject: [MikroORM],
      useFactory: (objectRelationalMapper: MikroORM) =>
        new MikroOrmWageringUnitOfWork(objectRelationalMapper),
    },
  ],
  exports: [WageringUnitOfWorkPort],
})
export class DatabaseModule {}
