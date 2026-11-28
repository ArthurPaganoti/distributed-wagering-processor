import { describe, expect, it } from 'bun:test';
import type { Response } from 'express';
import { HealthController } from '../../../../../../../src/modules/operations/adapters/inbound/http/health.controller.js';
import type { DependencyHealthReport } from '../../../../../../../src/modules/operations/application/ports/dependency-health-check.port.js';
import {
  CheckReadinessUseCase,
  type ReadinessResult,
} from '../../../../../../../src/modules/operations/application/use-cases/check-readiness/check-readiness.use-case.js';

class FixedReadiness extends CheckReadinessUseCase {
  constructor(private readonly result: ReadinessResult) {
    super([]);
  }

  override execute(): Promise<ReadinessResult> {
    return Promise.resolve(this.result);
  }
}

class RecordingResponse {
  statusCode: number | undefined;

  status(code: number): this {
    this.statusCode = code;

    return this;
  }
}

function controllerReporting(
  ready: boolean,
  dependencies: DependencyHealthReport[],
): HealthController {
  return new HealthController(new FixedReadiness({ ready, dependencies }));
}

describe('HealthController', () => {
  describe('live', () => {
    it('answers that the process is alive', () => {
      expect(controllerReporting(true, []).live()).toEqual({
        status: 'alive',
      });
    });
  });

  describe('ready', () => {
    it('answers ok with every dependency up when the application is ready', async () => {
      const response = new RecordingResponse();

      const body = await controllerReporting(true, [
        { dependency: 'postgres', healthy: true, details: undefined },
        { dependency: 'sqs', healthy: true, details: undefined },
      ]).ready(response as unknown as Response);

      expect(response.statusCode).toBe(200);
      expect(body).toEqual({
        status: 'ready',
        dependencies: [
          { dependency: 'postgres', status: 'up' },
          { dependency: 'sqs', status: 'up' },
        ],
      });
    });

    it('answers service unavailable and explains which dependency is down', async () => {
      const response = new RecordingResponse();

      const body = await controllerReporting(false, [
        { dependency: 'postgres', healthy: true, details: undefined },
        {
          dependency: 'sqs',
          healthy: false,
          details: 'Unreachable queues: wagering-events.fifo',
        },
      ]).ready(response as unknown as Response);

      expect(response.statusCode).toBe(503);
      expect(body).toEqual({
        status: 'not_ready',
        dependencies: [
          { dependency: 'postgres', status: 'up' },
          {
            dependency: 'sqs',
            status: 'down',
            details: 'Unreachable queues: wagering-events.fifo',
          },
        ],
      });
    });
  });
});
