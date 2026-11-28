import { describe, expect, it } from 'bun:test';
import type { Response } from 'express';
import { MetricsExpositionPort } from '../../../../../../src/modules/health/application/ports/metrics-exposition.port.js';
import { ReadMetricsUseCase } from '../../../../../../src/modules/health/application/use-cases/read-metrics.use-case.js';
import { MetricsController } from '../../../../../../src/modules/health/presentation/http/metrics.controller.js';

class FixedMetrics extends MetricsExpositionPort {
  render() {
    return Promise.resolve({
      contentType: 'text/plain; version=0.0.4; charset=utf-8',
      body: 'something_total 3\n',
    });
  }
}

describe('MetricsController', () => {
  it('answers the rendered metrics with their content type', async () => {
    const headers: Record<string, string> = {};
    const response = {
      setHeader: (name: string, value: string) => {
        headers[name] = value;
      },
    } as unknown as Response;

    const body = await new MetricsController(
      new ReadMetricsUseCase(new FixedMetrics()),
    ).metrics(response);

    expect(body).toBe('something_total 3\n');
    expect(headers).toEqual({
      'Content-Type': 'text/plain; version=0.0.4; charset=utf-8',
    });
  });
});
