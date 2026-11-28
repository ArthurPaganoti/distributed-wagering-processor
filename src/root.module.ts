import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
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
import { HealthController } from './modules/health/presentation/http/health.controller.js';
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
  controllers: [HealthController],
  providers: [
    { provide: APP_GUARD, useClass: AuthenticationGuard },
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
  ],
})
export class RootModule {}
