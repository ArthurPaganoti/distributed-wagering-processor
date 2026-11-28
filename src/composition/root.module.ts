import {
  type MiddlewareConsumer,
  Module,
  type NestModule,
  RequestMethod,
} from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { AuthenticationModule } from '../../infrastructure/authentication/authentication.module.js';
import { ConfigurationModule } from '../../infrastructure/configuration/configuration.module.js';
import { DatabaseModule } from '../../infrastructure/database/database.module.js';
import { HealthModule } from '../../infrastructure/health/health.module.js';
import { ObservabilityModule } from '../../infrastructure/observability/observability.module.js';
import { SystemModule } from '../../infrastructure/system/system.module.js';
import { OperationsModule } from '../modules/operations/operations.module.js';
import { WageringModule } from '../modules/wagering/wagering.module.js';
import { WalletModule } from '../modules/wallet/wallet.module.js';
import { AuthenticationGuard } from '../shared/adapters/inbound/http/authentication/authentication.guard.js';
import { CorrelationIdMiddleware } from '../shared/adapters/inbound/http/correlation/correlation-id.middleware.js';
import { HttpErrorFilter } from '../shared/adapters/inbound/http/errors/http-error.filter.js';
import { RequestLogMiddleware } from '../shared/adapters/inbound/http/logging/request-log.middleware.js';

@Module({
  imports: [
    ConfigurationModule,
    DatabaseModule,
    SystemModule,
    AuthenticationModule,
    HealthModule,
    ObservabilityModule,
    OperationsModule,
    WageringModule,
    WalletModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: AuthenticationGuard },
    { provide: APP_FILTER, useClass: HttpErrorFilter },
  ],
})
export class RootModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(CorrelationIdMiddleware, RequestLogMiddleware)
      .forRoutes({ path: '*path', method: RequestMethod.ALL });
  }
}
