import { z } from 'zod';
import {
  boundedWholeNumber,
  configurationOrThrow,
  type Environment,
  type EnvironmentParseResult,
  mapEnvironment,
  networkPort,
} from '../environment/environment-validation.js';

const defaultWorkerPort = 3001;
const largestOutboxBatchSize = 1_000;
const defaultOutboxBatchSize = 100;
const longestLeaseSeconds = 3_600;
const defaultLeaseSeconds = 30;
const shortestPollIntervalMilliseconds = 10;
const longestPollIntervalMilliseconds = 60_000;
const defaultPollIntervalMilliseconds = 500;
const largestMaximumAttempts = 1_000;
const defaultMaximumAttempts = 10;
const shortestDelayMilliseconds = 10;
const longestInitialDelayMilliseconds = 3_600_000;
const defaultInitialDelayMilliseconds = 1_000;
const longestMaximumDelayMilliseconds = 86_400_000;
const defaultMaximumDelayMilliseconds = 300_000;
const initialDelayVariable = 'PENDING_REFERENCE_INITIAL_DELAY_MILLISECONDS';
const maximumDelayVariable = 'PENDING_REFERENCE_MAXIMUM_DELAY_MILLISECONDS';
const comparedDelayVariables: readonly PropertyKey[] = [
  initialDelayVariable,
  maximumDelayVariable,
];

const leaseSeconds = () =>
  boundedWholeNumber(1, longestLeaseSeconds, defaultLeaseSeconds);

const pollIntervalMilliseconds = () =>
  boundedWholeNumber(
    shortestPollIntervalMilliseconds,
    longestPollIntervalMilliseconds,
    defaultPollIntervalMilliseconds,
  );

const workerEnvironmentSchema = z
  .object({
    WORKER_PORT: networkPort.default(defaultWorkerPort),
    OUTBOX_BATCH_SIZE: boundedWholeNumber(
      1,
      largestOutboxBatchSize,
      defaultOutboxBatchSize,
    ),
    OUTBOX_LEASE_SECONDS: leaseSeconds(),
    OUTBOX_POLL_INTERVAL_MILLISECONDS: pollIntervalMilliseconds(),
    PENDING_REFERENCE_MAXIMUM_ATTEMPTS: boundedWholeNumber(
      1,
      largestMaximumAttempts,
      defaultMaximumAttempts,
    ),
    PENDING_REFERENCE_INITIAL_DELAY_MILLISECONDS: boundedWholeNumber(
      shortestDelayMilliseconds,
      longestInitialDelayMilliseconds,
      defaultInitialDelayMilliseconds,
    ),
    PENDING_REFERENCE_MAXIMUM_DELAY_MILLISECONDS: boundedWholeNumber(
      shortestDelayMilliseconds,
      longestMaximumDelayMilliseconds,
      defaultMaximumDelayMilliseconds,
    ),
    PENDING_REFERENCE_LEASE_SECONDS: leaseSeconds(),
    PENDING_REFERENCE_POLL_INTERVAL_MILLISECONDS: pollIntervalMilliseconds(),
  })
  .refine(
    (parsed) =>
      parsed.PENDING_REFERENCE_MAXIMUM_DELAY_MILLISECONDS >=
      parsed.PENDING_REFERENCE_INITIAL_DELAY_MILLISECONDS,
    {
      path: [maximumDelayVariable],
      message: `must not be shorter than ${initialDelayVariable}`,
      when: (payload) =>
        payload.issues.every(
          (issue) => !comparedDelayVariables.includes(issue.path?.[0] ?? ''),
        ),
    },
  );

export interface OutboxPublisherSettings {
  readonly batchSize: number;
  readonly leaseSeconds: number;
  readonly pollIntervalMilliseconds: number;
}

export interface PendingReferenceRetrySchedule {
  readonly maximumAttempts: number;
  readonly initialDelayMilliseconds: number;
  readonly maximumDelayMilliseconds: number;
  readonly leaseSeconds: number;
  readonly pollIntervalMilliseconds: number;
}

export class WorkerConfiguration {
  private constructor(
    readonly http: { readonly port: number },
    readonly publisher: OutboxPublisherSettings,
    readonly pendingReferences: PendingReferenceRetrySchedule,
  ) {}

  static parse(
    environment: Environment,
  ): EnvironmentParseResult<WorkerConfiguration> {
    return mapEnvironment(
      workerEnvironmentSchema,
      environment,
      (parsed) =>
        new WorkerConfiguration(
          { port: parsed.WORKER_PORT },
          {
            batchSize: parsed.OUTBOX_BATCH_SIZE,
            leaseSeconds: parsed.OUTBOX_LEASE_SECONDS,
            pollIntervalMilliseconds: parsed.OUTBOX_POLL_INTERVAL_MILLISECONDS,
          },
          {
            maximumAttempts: parsed.PENDING_REFERENCE_MAXIMUM_ATTEMPTS,
            initialDelayMilliseconds:
              parsed.PENDING_REFERENCE_INITIAL_DELAY_MILLISECONDS,
            maximumDelayMilliseconds:
              parsed.PENDING_REFERENCE_MAXIMUM_DELAY_MILLISECONDS,
            leaseSeconds: parsed.PENDING_REFERENCE_LEASE_SECONDS,
            pollIntervalMilliseconds:
              parsed.PENDING_REFERENCE_POLL_INTERVAL_MILLISECONDS,
          },
        ),
    );
  }

  static fromEnvironment(environment: Environment): WorkerConfiguration {
    return configurationOrThrow(WorkerConfiguration.parse(environment));
  }
}
