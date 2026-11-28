import { describe, expect, it } from 'bun:test';
import {
  healthyReport,
  unhealthyReport,
} from '../../../../../../../src/modules/operations/application/use-cases/check-readiness/dependency-health-reports.js';

describe('dependency health reports', () => {
  it('describes a healthy dependency without details', () => {
    expect(healthyReport('postgres')).toEqual({
      dependency: 'postgres',
      healthy: true,
      details: undefined,
    });
  });

  it('describes an unhealthy dependency with the reason', () => {
    expect(unhealthyReport('sqs', 'Unreachable queues: a.fifo')).toEqual({
      dependency: 'sqs',
      healthy: false,
      details: 'Unreachable queues: a.fifo',
    });
  });
});
