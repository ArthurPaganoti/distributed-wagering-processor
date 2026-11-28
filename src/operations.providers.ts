import type { Provider } from '@nestjs/common';
import {
  type DependencyHealthCheckPort,
  dependencyHealthChecksToken,
} from './modules/health/application/ports/dependency-health-check.port.js';
import { MetricsExpositionPort } from './modules/health/application/ports/metrics-exposition.port.js';
import { CheckReadinessUseCase } from './modules/health/application/use-cases/check-readiness.use-case.js';
import { ReadMetricsUseCase } from './modules/health/application/use-cases/read-metrics.use-case.js';
import { HealthController } from './modules/health/presentation/http/health.controller.js';
import { MetricsController } from './modules/health/presentation/http/metrics.controller.js';

export const operationsControllers = [HealthController, MetricsController];

export const operationsProviders: Provider[] = [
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
];
