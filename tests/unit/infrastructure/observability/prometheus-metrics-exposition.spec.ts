import { describe, expect, it } from 'bun:test';
import { Counter, Registry } from 'prom-client';
import { PrometheusMetricsExposition } from '../../../../infrastructure/observability/prometheus-metrics-exposition.js';
import { ReadMetricsUseCase } from '../../../../src/modules/operations/application/use-cases/read-metrics/read-metrics.use-case.js';

describe('PrometheusMetricsExposition', () => {
  it('renders the registry in the prometheus text format with its content type', async () => {
    const registry = new Registry();
    const counter = new Counter({
      name: 'something_total',
      help: 'Something that happened',
      registers: [registry],
    });

    counter.inc(3);

    const document = await new ReadMetricsUseCase(
      new PrometheusMetricsExposition(registry),
    ).execute();

    expect(document.contentType).toBe(registry.contentType);
    expect(document.body).toContain('# TYPE something_total counter');
    expect(document.body).toContain('something_total 3');
  });
});
