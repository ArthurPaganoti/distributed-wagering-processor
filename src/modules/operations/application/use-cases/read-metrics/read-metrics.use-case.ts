import type {
  MetricsDocument,
  MetricsExpositionPort,
} from '../../ports/metrics-exposition.port.js';

export class ReadMetricsUseCase {
  constructor(private readonly metrics: MetricsExpositionPort) {}

  execute(): Promise<MetricsDocument> {
    return this.metrics.render();
  }
}
