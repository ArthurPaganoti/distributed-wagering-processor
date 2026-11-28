import type { DependencyHealthReport } from '../../ports/dependency-health-check.port.js';

export function healthyReport(dependency: string): DependencyHealthReport {
  return { dependency, healthy: true, details: undefined };
}

export function unhealthyReport(
  dependency: string,
  details: string,
): DependencyHealthReport {
  return { dependency, healthy: false, details };
}
