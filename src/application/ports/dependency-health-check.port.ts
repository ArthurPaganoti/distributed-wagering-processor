export interface DependencyHealthReport {
  readonly dependency: string;
  readonly healthy: boolean;
  readonly details: string | undefined;
}

export abstract class DependencyHealthCheckPort {
  abstract readonly dependency: string;

  abstract check(): Promise<DependencyHealthReport>;
}

export const dependencyHealthChecksToken = Symbol('DependencyHealthChecks');
