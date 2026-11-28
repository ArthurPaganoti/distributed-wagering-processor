export interface LatencySummary {
  readonly count: number;
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly maximum: number;
  readonly mean: number;
}

export interface RequestSample {
  readonly status: number;
  readonly latencyMilliseconds: number;
  readonly idempotentReplay: boolean;
}

export interface PhaseSummary {
  readonly name: string;
  readonly requests: number;
  readonly durationSeconds: number;
  readonly throughputPerSecond: number;
  readonly latency: LatencySummary;
  readonly statusCounts: Readonly<Record<string, number>>;
  readonly idempotentReplays: number;
  readonly errorRate: number;
}

export const emptyLatencySummary: LatencySummary = {
  count: 0,
  p50: 0,
  p95: 0,
  p99: 0,
  maximum: 0,
  mean: 0,
};

const millisecondsPerSecond = 1_000;
const networkFailureStatus = 0;
const firstServerErrorStatus = 500;
const percentileScale = 100;

export function percentileOf(
  sortedValues: readonly number[],
  percentile: number,
): number {
  if (sortedValues.length === 0) {
    return 0;
  }

  const rank = Math.ceil((percentile / percentileScale) * sortedValues.length);
  const index = Math.min(Math.max(rank, 1), sortedValues.length) - 1;

  return sortedValues[index] ?? 0;
}

export function summarizeLatencies(values: readonly number[]): LatencySummary {
  if (values.length === 0) {
    return emptyLatencySummary;
  }

  const sorted = values.toSorted((left, right) => left - right);
  const total = sorted.reduce((sum, value) => sum + value, 0);

  return {
    count: sorted.length,
    p50: percentileOf(sorted, 50),
    p95: percentileOf(sorted, 95),
    p99: percentileOf(sorted, 99),
    maximum: sorted.at(-1) ?? 0,
    mean: total / sorted.length,
  };
}

export function isFailedRequest(status: number): boolean {
  return status === networkFailureStatus || status >= firstServerErrorStatus;
}

export function summarizePhase(
  name: string,
  samples: readonly RequestSample[],
  durationMilliseconds: number,
): PhaseSummary {
  const durationSeconds = durationMilliseconds / millisecondsPerSecond;
  const statusCounts: Record<string, number> = {};

  for (const sample of samples) {
    const status = String(sample.status);

    statusCounts[status] = (statusCounts[status] ?? 0) + 1;
  }

  const failures = samples.filter((sample) => isFailedRequest(sample.status));

  return {
    name,
    requests: samples.length,
    durationSeconds,
    throughputPerSecond:
      durationSeconds > 0 ? samples.length / durationSeconds : 0,
    latency: summarizeLatencies(
      samples.map((sample) => sample.latencyMilliseconds),
    ),
    statusCounts,
    idempotentReplays: samples.filter((sample) => sample.idempotentReplay)
      .length,
    errorRate: samples.length > 0 ? failures.length / samples.length : 0,
  };
}
