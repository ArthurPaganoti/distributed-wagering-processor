import type {
  DependencyHealthCheckPort,
  DependencyHealthReport,
} from '../../ports/dependency-health-check.port.js';
import { unhealthyReport } from './dependency-health-reports.js';

export interface ReadinessResult {
  readonly ready: boolean;
  readonly dependencies: readonly DependencyHealthReport[];
}

export const defaultHealthCheckTimeoutMilliseconds = 2000;

export const failedCheckDetails = 'Check failed';

export class CheckReadinessUseCase {
  constructor(
    private readonly healthChecks: readonly DependencyHealthCheckPort[],
    private readonly timeoutMilliseconds: number = defaultHealthCheckTimeoutMilliseconds,
  ) {}

  async execute(): Promise<ReadinessResult> {
    const dependencies = await Promise.all(
      this.healthChecks.map((healthCheck) =>
        this.checkWithTimeout(healthCheck),
      ),
    );

    const ready = dependencies.every((report) => report.healthy);

    return { ready, dependencies };
  }

  private async checkWithTimeout(
    healthCheck: DependencyHealthCheckPort,
  ): Promise<DependencyHealthReport> {
    const { dependency } = healthCheck;
    const timeoutDetails = `No answer within ${String(this.timeoutMilliseconds)} milliseconds`;

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<DependencyHealthReport>((resolve) => {
      timeoutHandle = setTimeout(() => {
        resolve(unhealthyReport(dependency, timeoutDetails));
      }, this.timeoutMilliseconds);
    });

    try {
      return await Promise.race([healthCheck.check(), timeout]);
    } catch {
      return unhealthyReport(dependency, failedCheckDetails);
    } finally {
      clearTimeout(timeoutHandle);
    }
  }
}
