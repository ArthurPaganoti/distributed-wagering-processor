import { Global, Logger, Module } from '@nestjs/common';
import { Registry } from 'prom-client';
import { MetricsExpositionPort } from '../../src/modules/health/application/ports/metrics-exposition.port.js';
import { ReconciliationRecorderPort } from '../../src/modules/wallet/application/ports/reconciliation-recorder.port.js';
import { PrometheusMetricsExposition } from './prometheus-metrics-exposition.js';
import { PrometheusReconciliationRecorder } from './prometheus-reconciliation-recorder.js';

@Global()
@Module({
  providers: [
    { provide: Registry, useFactory: () => new Registry() },
    {
      provide: MetricsExpositionPort,
      inject: [Registry],
      useFactory: (registry: Registry) =>
        new PrometheusMetricsExposition(registry),
    },
    {
      provide: ReconciliationRecorderPort,
      inject: [Registry],
      useFactory: (registry: Registry) =>
        new PrometheusReconciliationRecorder(
          registry,
          new Logger(PrometheusReconciliationRecorder.name),
        ),
    },
  ],
  exports: [Registry, MetricsExpositionPort, ReconciliationRecorderPort],
})
export class ObservabilityModule {}
