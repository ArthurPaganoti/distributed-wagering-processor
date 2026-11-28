import { Global, Logger, Module } from '@nestjs/common';
import { collectDefaultMetrics, Registry } from 'prom-client';
import { MetricsExpositionPort } from '../../src/modules/operations/application/ports/metrics-exposition.port.js';
import { ReconciliationRecorderPort } from '../../src/modules/wallet/application/ports/reconciliation-recorder.port.js';
import { LogContextPort } from '../../src/shared/application/ports/log-context.port.js';
import { TelemetryPort } from '../../src/shared/application/ports/telemetry.port.js';
import { ApplicationConfiguration } from '../configuration/application/application-configuration.js';
import { AsyncLogContext } from './async-log-context.js';
import { JsonLogger } from './json-logger.js';
import { PrometheusMetricsExposition } from './prometheus-metrics-exposition.js';
import { PrometheusReconciliationRecorder } from './prometheus-reconciliation-recorder.js';
import { PrometheusTelemetry } from './prometheus-telemetry.js';

export function createMetricsRegistry(): Registry {
  const registry = new Registry();

  collectDefaultMetrics({ register: registry });

  return registry;
}

@Global()
@Module({
  providers: [
    { provide: Registry, useFactory: createMetricsRegistry },
    { provide: AsyncLogContext, useFactory: () => new AsyncLogContext() },
    { provide: LogContextPort, useExisting: AsyncLogContext },
    {
      provide: JsonLogger,
      inject: [ApplicationConfiguration, AsyncLogContext],
      useFactory: (
        configuration: ApplicationConfiguration,
        logContext: AsyncLogContext,
      ) => new JsonLogger(configuration.logLevel, logContext),
    },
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
    {
      provide: TelemetryPort,
      inject: [Registry],
      useFactory: (registry: Registry) =>
        new PrometheusTelemetry(registry, new Logger(PrometheusTelemetry.name)),
    },
  ],
  exports: [
    Registry,
    LogContextPort,
    JsonLogger,
    MetricsExpositionPort,
    ReconciliationRecorderPort,
    TelemetryPort,
  ],
})
export class ObservabilityModule {}
