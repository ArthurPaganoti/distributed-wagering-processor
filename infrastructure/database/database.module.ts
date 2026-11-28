import { MikroOrmModule } from '@mikro-orm/nestjs';
import { MikroORM, PostgreSqlDriver } from '@mikro-orm/postgresql';
import { Global, Module } from '@nestjs/common';
import { WagerTransactionReaderPort } from '../../src/modules/wagering/application/ports/wager-transaction-reader.port.js';
import { WageringUnitOfWorkPort } from '../../src/modules/wagering/application/ports/wagering-unit-of-work.port.js';
import { WalletReaderPort } from '../../src/modules/wallet/application/ports/wallet-reader.port.js';
import { DatabaseConfiguration } from '../configuration/database/database-configuration.js';
import { MikroOrmWageringUnitOfWork } from './mikro-orm-wagering-unit-of-work.js';
import { createMikroOrmOptions } from './mikro-orm.options.js';
import { MikroOrmWagerTransactionReader } from './readers/mikro-orm-wager-transaction.reader.js';
import { MikroOrmWalletReader } from './readers/mikro-orm-wallet.reader.js';

@Global()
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
    {
      provide: WalletReaderPort,
      inject: [MikroORM],
      useFactory: (objectRelationalMapper: MikroORM) =>
        new MikroOrmWalletReader(objectRelationalMapper),
    },
    {
      provide: WagerTransactionReaderPort,
      inject: [MikroORM],
      useFactory: (objectRelationalMapper: MikroORM) =>
        new MikroOrmWagerTransactionReader(objectRelationalMapper),
    },
  ],
  exports: [
    WageringUnitOfWorkPort,
    WalletReaderPort,
    WagerTransactionReaderPort,
  ],
})
export class DatabaseModule {}
