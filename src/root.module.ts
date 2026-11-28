import {
  type MiddlewareConsumer,
  Module,
  type NestModule,
  RequestMethod,
} from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { AuthenticationModule } from '../infrastructure/authentication/authentication.module.js';
import { ConfigurationModule } from '../infrastructure/configuration/configuration.module.js';
import { DatabaseModule } from '../infrastructure/database/database.module.js';
import { HealthModule } from '../infrastructure/health/health.module.js';
import { SystemModule } from '../infrastructure/system/system.module.js';
import { ClockPort } from './core/application/ports/clock.port.js';
import { IdentifierGeneratorPort } from './core/application/ports/identifier-generator.port.js';
import {
  type DependencyHealthCheckPort,
  dependencyHealthChecksToken,
} from './modules/health/application/ports/dependency-health-check.port.js';
import { CheckReadinessUseCase } from './modules/health/application/use-cases/check-readiness.use-case.js';
import { AuthenticationGuard } from './core/presentation/http/authentication/authentication.guard.js';
import { CorrelationIdMiddleware } from './core/presentation/http/correlation/correlation-id.middleware.js';
import { HttpErrorFilter } from './core/presentation/http/errors/http-error.filter.js';
import { HealthController } from './modules/health/presentation/http/health.controller.js';
import { WagerTransactionReaderPort } from './modules/wagering/application/ports/wager-transaction-reader.port.js';
import { FindProviderWagerTransactionUseCase } from './modules/wagering/application/use-cases/find-provider-wager-transaction.use-case.js';
import { GetWagerTransactionUseCase } from './modules/wagering/application/use-cases/get-wager-transaction.use-case.js';
import { ProviderWagerTransactionsController } from './modules/wagering/presentation/http/provider-wager-transactions.controller.js';
import { WagerTransactionsController } from './modules/wagering/presentation/http/wager-transactions.controller.js';
import { WalletOpeningController } from './modules/wagering/presentation/http/wallet-opening.controller.js';
import { WalletReaderPort } from './modules/wallet/application/ports/wallet-reader.port.js';
import { GetWalletUseCase } from './modules/wallet/application/use-cases/get-wallet.use-case.js';
import { ListWalletLedgerUseCase } from './modules/wallet/application/use-cases/list-wallet-ledger.use-case.js';
import { WalletsController } from './modules/wallet/presentation/http/wallets.controller.js';
import { WageringUnitOfWorkPort } from './modules/wagering/application/ports/wagering-unit-of-work.port.js';
import { WagerTransactionProcessor } from './modules/wagering/application/services/wager-transaction-processor.js';
import { OpenWalletUseCase } from './modules/wagering/application/use-cases/open-wallet.use-case.js';
import { SubmitWagerTransactionUseCase } from './modules/wagering/application/use-cases/submit-wager-transaction.use-case.js';

@Module({
  imports: [
    ConfigurationModule,
    DatabaseModule,
    SystemModule,
    AuthenticationModule,
    HealthModule,
  ],
  controllers: [
    HealthController,
    WalletOpeningController,
    WalletsController,
    WagerTransactionsController,
    ProviderWagerTransactionsController,
  ],
  providers: [
    { provide: APP_GUARD, useClass: AuthenticationGuard },
    { provide: APP_FILTER, useClass: HttpErrorFilter },
    {
      provide: CheckReadinessUseCase,
      inject: [dependencyHealthChecksToken],
      useFactory: (healthChecks: DependencyHealthCheckPort[]) =>
        new CheckReadinessUseCase(healthChecks),
    },
    {
      provide: WagerTransactionProcessor,
      inject: [ClockPort, IdentifierGeneratorPort],
      useFactory: (clock: ClockPort, identifiers: IdentifierGeneratorPort) =>
        new WagerTransactionProcessor(clock, identifiers),
    },
    {
      provide: SubmitWagerTransactionUseCase,
      inject: [
        WageringUnitOfWorkPort,
        WagerTransactionProcessor,
        ClockPort,
        IdentifierGeneratorPort,
      ],
      useFactory: (
        unitOfWork: WageringUnitOfWorkPort,
        processor: WagerTransactionProcessor,
        clock: ClockPort,
        identifiers: IdentifierGeneratorPort,
      ) =>
        new SubmitWagerTransactionUseCase(
          unitOfWork,
          processor,
          clock,
          identifiers,
        ),
    },
    {
      provide: OpenWalletUseCase,
      inject: [WageringUnitOfWorkPort, ClockPort, IdentifierGeneratorPort],
      useFactory: (
        unitOfWork: WageringUnitOfWorkPort,
        clock: ClockPort,
        identifiers: IdentifierGeneratorPort,
      ) => new OpenWalletUseCase(unitOfWork, clock, identifiers),
    },
    {
      provide: GetWalletUseCase,
      inject: [WalletReaderPort],
      useFactory: (wallets: WalletReaderPort) => new GetWalletUseCase(wallets),
    },
    {
      provide: ListWalletLedgerUseCase,
      inject: [WalletReaderPort],
      useFactory: (wallets: WalletReaderPort) =>
        new ListWalletLedgerUseCase(wallets),
    },
    {
      provide: GetWagerTransactionUseCase,
      inject: [WagerTransactionReaderPort],
      useFactory: (transactions: WagerTransactionReaderPort) =>
        new GetWagerTransactionUseCase(transactions),
    },
    {
      provide: FindProviderWagerTransactionUseCase,
      inject: [WagerTransactionReaderPort],
      useFactory: (transactions: WagerTransactionReaderPort) =>
        new FindProviderWagerTransactionUseCase(transactions),
    },
  ],
})
export class RootModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(CorrelationIdMiddleware)
      .forRoutes({ path: '*path', method: RequestMethod.ALL });
  }
}
