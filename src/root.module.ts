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
import { ObservabilityModule } from '../infrastructure/observability/observability.module.js';
import { SystemModule } from '../infrastructure/system/system.module.js';
import { ClockPort } from './core/application/ports/clock.port.js';
import { IdentifierGeneratorPort } from './core/application/ports/identifier-generator.port.js';
import { AuthenticationGuard } from './core/presentation/http/authentication/authentication.guard.js';
import { CorrelationIdMiddleware } from './core/presentation/http/correlation/correlation-id.middleware.js';
import { HttpErrorFilter } from './core/presentation/http/errors/http-error.filter.js';
import {
  type DependencyHealthCheckPort,
  dependencyHealthChecksToken,
} from './modules/health/application/ports/dependency-health-check.port.js';
import { MetricsExpositionPort } from './modules/health/application/ports/metrics-exposition.port.js';
import { CheckReadinessUseCase } from './modules/health/application/use-cases/check-readiness.use-case.js';
import { ReadMetricsUseCase } from './modules/health/application/use-cases/read-metrics.use-case.js';
import { HealthController } from './modules/health/presentation/http/health.controller.js';
import { MetricsController } from './modules/health/presentation/http/metrics.controller.js';
import { WagerTransactionReaderPort } from './modules/wagering/application/ports/wager-transaction-reader.port.js';
import { WageringUnitOfWorkPort } from './modules/wagering/application/ports/wagering-unit-of-work.port.js';
import { FindProviderWagerTransactionUseCase } from './modules/wagering/application/use-cases/find-provider-wager-transaction.use-case.js';
import { GetWagerTransactionUseCase } from './modules/wagering/application/use-cases/get-wager-transaction.use-case.js';
import { OpenWalletUseCase } from './modules/wagering/application/use-cases/open-wallet.use-case.js';
import { ProviderWagerTransactionsController } from './modules/wagering/presentation/http/provider-wager-transactions.controller.js';
import { WagerTransactionsController } from './modules/wagering/presentation/http/wager-transactions.controller.js';
import { WalletOpeningController } from './modules/wagering/presentation/http/wallet-opening.controller.js';
import { ReconciliationRecorderPort } from './modules/wallet/application/ports/reconciliation-recorder.port.js';
import { WalletReaderPort } from './modules/wallet/application/ports/wallet-reader.port.js';
import { GetWalletUseCase } from './modules/wallet/application/use-cases/get-wallet.use-case.js';
import { ListWalletLedgerUseCase } from './modules/wallet/application/use-cases/list-wallet-ledger.use-case.js';
import { ReconcileWalletUseCase } from './modules/wallet/application/use-cases/reconcile-wallet.use-case.js';
import { WalletsController } from './modules/wallet/presentation/http/wallets.controller.js';
import { wagerSubmissionProviders } from './wager-submission.providers.js';

@Module({
  imports: [
    ConfigurationModule,
    DatabaseModule,
    SystemModule,
    AuthenticationModule,
    HealthModule,
    ObservabilityModule,
  ],
  controllers: [
    HealthController,
    MetricsController,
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
    ...wagerSubmissionProviders,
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
      provide: ReconcileWalletUseCase,
      inject: [WalletReaderPort, ReconciliationRecorderPort],
      useFactory: (
        wallets: WalletReaderPort,
        recorder: ReconciliationRecorderPort,
      ) => new ReconcileWalletUseCase(wallets, recorder),
    },
    {
      provide: ReadMetricsUseCase,
      inject: [MetricsExpositionPort],
      useFactory: (metrics: MetricsExpositionPort) =>
        new ReadMetricsUseCase(metrics),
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
