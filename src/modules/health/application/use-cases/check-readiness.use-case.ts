import type {
  DependencyHealthCheckPort,
  DependencyHealthReport,
} from '../ports/dependency-health-check.port.js';

export interface ReadinessResult {
  readonly ready: boolean;
  readonly dependencies: readonly DependencyHealthReport[];
}

export const defaultHealthCheckTimeoutInMilliseconds = 2000;

export const failedCheckDetails = 'Check failed';

export class CheckReadinessUseCase {
  constructor(
    private readonly healthChecks: readonly DependencyHealthCheckPort[],
    private readonly timeoutInMilliseconds: number = defaultHealthCheckTimeoutInMilliseconds,
  ) {}

  async execute(): Promise<ReadinessResult> {
    const dependencies = await Promise.all(
      this.healthChecks.map((healthCheck) =>
        this.checkWithTimeout(healthCheck),
      ),
    );

    return {
      ready: dependencies.every((report) => report.healthy),
      dependencies,
    };
  }

  private async checkWithTimeout(
    healthCheck: DependencyHealthCheckPort,
  ): Promise<DependencyHealthReport> {
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<DependencyHealthReport>((resolve) => {
      timeoutHandle = setTimeout(() => {
        resolve({
          dependency: healthCheck.dependency,
          healthy: false,
          details: `No answer within ${this.timeoutInMilliseconds} milliseconds`,
        });
      }, this.timeoutInMilliseconds);
    });

    try {
      return await Promise.race([healthCheck.check(), timeout]);
    } catch {
      return {
        dependency: healthCheck.dependency,
        healthy: false,
        details: failedCheckDetails,
      };
    } finally {
      clearTimeout(timeoutHandle);
    }
  }
}
