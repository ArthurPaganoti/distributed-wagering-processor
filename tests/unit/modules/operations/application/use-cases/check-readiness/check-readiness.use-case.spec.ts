import { describe, expect, it } from 'bun:test';
import {
  DependencyHealthCheckPort,
  type DependencyHealthReport,
} from '../../../../../../../src/modules/operations/application/ports/dependency-health-check.port.js';
import {
  CheckReadinessUseCase,
  defaultHealthCheckTimeoutMilliseconds,
  failedCheckDetails,
} from '../../../../../../../src/modules/operations/application/use-cases/check-readiness/check-readiness.use-case.js';

class FixedHealthCheck extends DependencyHealthCheckPort {
  constructor(
    readonly dependency: string,
    private readonly answer: () => Promise<DependencyHealthReport>,
  ) {
    super();
  }

  check(): Promise<DependencyHealthReport> {
    return this.answer();
  }
}

function healthy(dependency: string): FixedHealthCheck {
  return new FixedHealthCheck(dependency, () =>
    Promise.resolve({ dependency, healthy: true, details: undefined }),
  );
}

function unhealthy(dependency: string, details: string): FixedHealthCheck {
  return new FixedHealthCheck(dependency, () =>
    Promise.resolve({ dependency, healthy: false, details }),
  );
}

describe('CheckReadinessUseCase', () => {
  it('is ready when every dependency is healthy', async () => {
    const readiness = await new CheckReadinessUseCase([
      healthy('postgres'),
      healthy('sqs'),
    ]).execute();

    expect(readiness).toEqual({
      ready: true,
      dependencies: [
        { dependency: 'postgres', healthy: true, details: undefined },
        { dependency: 'sqs', healthy: true, details: undefined },
      ],
    });
  });

  it('is not ready when any dependency is unhealthy', async () => {
    const readiness = await new CheckReadinessUseCase([
      healthy('postgres'),
      unhealthy('sqs', 'Unreachable queues: wagering-events.fifo'),
    ]).execute();

    expect(readiness.ready).toBe(false);
    expect(readiness.dependencies[1]).toEqual({
      dependency: 'sqs',
      healthy: false,
      details: 'Unreachable queues: wagering-events.fifo',
    });
  });

  it('is ready when there is nothing to check', async () => {
    const readiness = await new CheckReadinessUseCase([]).execute();

    expect(readiness).toEqual({ ready: true, dependencies: [] });
  });

  it('turns a failing check into an unhealthy dependency without exposing the error message', async () => {
    const failingCheck = new FixedHealthCheck('postgres', () =>
      Promise.reject(
        new Error('password authentication failed for user "wagering"'),
      ),
    );

    const readiness = await new CheckReadinessUseCase([failingCheck]).execute();

    expect(readiness.ready).toBe(false);
    expect(readiness.dependencies[0]).toEqual({
      dependency: 'postgres',
      healthy: false,
      details: 'Check failed',
    });
  });

  it('describes a failure that is not an error object the same way', async () => {
    const failingCheck = new FixedHealthCheck('postgres', () =>
      Promise.reject(new Error('plain failure')).catch(() => {
        throw 'plain failure';
      }),
    );

    const readiness = await new CheckReadinessUseCase([failingCheck]).execute();

    expect(readiness.dependencies[0]?.details).toBe(failedCheckDetails);
  });

  it('marks a dependency as unhealthy when it does not answer in time', async () => {
    const silentCheck = new FixedHealthCheck(
      'sqs',
      () => new Promise<DependencyHealthReport>(() => {}),
    );

    const readiness = await new CheckReadinessUseCase(
      [silentCheck],
      20,
    ).execute();

    expect(readiness.ready).toBe(false);
    expect(readiness.dependencies[0]).toEqual({
      dependency: 'sqs',
      healthy: false,
      details: 'No answer within 20 milliseconds',
    });
  });

  it('checks every dependency at the same time', async () => {
    const slowCheck = (dependency: string) =>
      new FixedHealthCheck(
        dependency,
        () =>
          new Promise((resolve) => {
            setTimeout(
              () => resolve({ dependency, healthy: true, details: undefined }),
              100,
            );
          }),
      );
    const startedAt = performance.now();

    await new CheckReadinessUseCase([
      slowCheck('postgres'),
      slowCheck('sqs'),
    ]).execute();

    expect(performance.now() - startedAt).toBeLessThan(180);
  });

  it('waits two seconds for each dependency by default', () => {
    expect(defaultHealthCheckTimeoutMilliseconds).toBe(2000);
  });
});
