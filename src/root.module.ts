import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuthenticationModule } from '../infrastructure/authentication/authentication.module.js';
import { ConfigurationModule } from '../infrastructure/configuration/configuration.module.js';
import { DatabaseModule } from '../infrastructure/database/database.module.js';
import { HealthModule } from '../infrastructure/health/health.module.js';
import {
  type DependencyHealthCheckPort,
  dependencyHealthChecksToken,
} from './modules/health/application/ports/dependency-health-check.port.js';
import { CheckReadinessUseCase } from './modules/health/application/use-cases/check-readiness.use-case.js';
import { AuthenticationGuard } from './core/presentation/http/authentication/authentication.guard.js';
import { HealthController } from './modules/health/presentation/http/health.controller.js';

@Module({
  imports: [
    ConfigurationModule,
    DatabaseModule,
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
  ],
})
export class RootModule {}
