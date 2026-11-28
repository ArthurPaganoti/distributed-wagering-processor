import { Module } from '@nestjs/common';
import { HealthController } from './adapters/inbound/http/health.controller.js';
import { MetricsController } from './adapters/inbound/http/metrics.controller.js';
import {
  type DependencyHealthCheckPort,
  dependencyHealthChecksToken,
} from './application/ports/dependency-health-check.port.js';
import { MetricsExpositionPort } from './application/ports/metrics-exposition.port.js';
import { CheckReadinessUseCase } from './application/use-cases/check-readiness/check-readiness.use-case.js';
import { ReadMetricsUseCase } from './application/use-cases/read-metrics/read-metrics.use-case.js';

@Module({
  controllers: [HealthController, MetricsController],
  providers: [
    {
      provide: CheckReadinessUseCase,
      inject: [dependencyHealthChecksToken],
      useFactory: (healthChecks: DependencyHealthCheckPort[]) =>
        new CheckReadinessUseCase(healthChecks),
    },
    {
      provide: ReadMetricsUseCase,
      inject: [MetricsExpositionPort],
      useFactory: (metrics: MetricsExpositionPort) =>
        new ReadMetricsUseCase(metrics),
    },
  ],
})
export class OperationsModule {}
