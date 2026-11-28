import type { Registry } from 'prom-client';
import {
  type MetricsDocument,
  MetricsExpositionPort,
} from '../../src/modules/operations/application/ports/metrics-exposition.port.js';

export class PrometheusMetricsExposition extends MetricsExpositionPort {
  constructor(private readonly registry: Registry) {
    super();
  }

  async render(): Promise<MetricsDocument> {
    return {
      contentType: this.registry.contentType,
      body: await this.registry.metrics(),
    };
  }
}
