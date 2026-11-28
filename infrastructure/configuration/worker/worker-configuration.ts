import { z } from 'zod';
import {
  boundedWholeNumber,
  configurationOrThrow,
  type Environment,
  type EnvironmentParseResult,
  mapEnvironment,
} from '../environment/environment-validation.js';

const longestLeaseSeconds = 3_600;
const defaultLeaseSeconds = 30;
const shortestPollIntervalMilliseconds = 10;
const longestPollIntervalMilliseconds = 60_000;
const defaultPollIntervalMilliseconds = 500;
const leaseSeconds = () =>
  boundedWholeNumber(1, longestLeaseSeconds, defaultLeaseSeconds);

const pollIntervalMilliseconds = () =>
  boundedWholeNumber(
    shortestPollIntervalMilliseconds,
    longestPollIntervalMilliseconds,
    defaultPollIntervalMilliseconds,
  );

const workerEnvironmentSchema = z.object({
  OUTBOX_LEASE_SECONDS: leaseSeconds(),
  OUTBOX_POLL_INTERVAL_MILLISECONDS: pollIntervalMilliseconds(),
});

export interface OutboxPublisherSettings {
  readonly leaseSeconds: number;
  readonly pollIntervalMilliseconds: number;
}

export class WorkerConfiguration {
  private constructor(readonly publisher: OutboxPublisherSettings) {}

  static parse(
    environment: Environment,
  ): EnvironmentParseResult<WorkerConfiguration> {
    return mapEnvironment(
      workerEnvironmentSchema,
      environment,
      (parsed) =>
        new WorkerConfiguration({
          leaseSeconds: parsed.OUTBOX_LEASE_SECONDS,
          pollIntervalMilliseconds: parsed.OUTBOX_POLL_INTERVAL_MILLISECONDS,
        }),
    );
  }

  static fromEnvironment(environment: Environment): WorkerConfiguration {
    return configurationOrThrow(WorkerConfiguration.parse(environment));
  }
}
