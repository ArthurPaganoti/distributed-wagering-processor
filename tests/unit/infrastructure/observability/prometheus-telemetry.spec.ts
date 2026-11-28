import type { LoggerService } from '@nestjs/common';
import { beforeEach, describe, expect, it } from 'bun:test';
import { Registry } from 'prom-client';
import {
  deadLettersMetricName,
  duplicatesMetricName,
  lockConflictsMetricName,
  processingDurationMetricName,
  PrometheusTelemetry,
  publicationLagMetricName,
  retriesMetricName,
  transactionsMetricName,
} from '../../../../infrastructure/observability/prometheus-telemetry.js';
import {
  DuplicateKind,
  LockConflictCode,
  RetrySource,
  SubmissionChannel,
  type TransactionSubmission,
} from '../../../../src/shared/application/ports/telemetry.port.js';

let registry: Registry;
let logged: unknown[];
let telemetry: PrometheusTelemetry;

const submission: TransactionSubmission = {
  transactionId: 'transaction-1',
  walletId: 'wallet-1',
  providerId: 'provider-a',
  kind: 'BET',
  status: 'PROCESSED',
  failureCode: undefined,
  channel: SubmissionChannel.Http,
  duplicate: undefined,
  durationMilliseconds: 40,
};

async function valuesOf(metricName: string) {
  return (await registry.getSingleMetric(metricName)?.get())?.values ?? [];
}

async function valueOf(
  metricName: string,
  labels: Record<string, string | number> = {},
): Promise<number | undefined> {
  const values = await valuesOf(metricName);

  return values.find((value) =>
    Object.entries(labels).every(
      ([label, expected]) => value.labels[label] === expected,
    ),
  )?.value;
}

beforeEach(() => {
  registry = new Registry();
  logged = [];

  const logger: LoggerService = {
    log: (message: unknown) => {
      logged.push(message);
    },
    warn: () => undefined,
    error: () => undefined,
  };

  telemetry = new PrometheusTelemetry(registry, logger);
});

describe('PrometheusTelemetry', () => {
  it('counts a first submission by channel, kind and status and measures its duration', async () => {
    telemetry.transactionSubmitted(submission);
    telemetry.transactionSubmitted({
      ...submission,
      channel: SubmissionChannel.Queue,
      status: 'REJECTED',
      failureCode: 'INSUFFICIENT_FUNDS',
    });

    expect(
      await valueOf(transactionsMetricName, {
        channel: 'http',
        kind: 'BET',
        status: 'PROCESSED',
      }),
    ).toBe(1);
    expect(
      await valueOf(transactionsMetricName, {
        channel: 'queue',
        kind: 'BET',
        status: 'REJECTED',
      }),
    ).toBe(1);
    expect(
      await valueOf(`${processingDurationMetricName}`, {
        channel: 'http',
        le: 0.05,
      }),
    ).toBe(1);
  });

  it('counts a duplicate as a duplicate, not as a new transaction', async () => {
    telemetry.transactionSubmitted({
      ...submission,
      duplicate: DuplicateKind.IdempotentReplay,
    });
    telemetry.transactionSubmitted({
      ...submission,
      channel: SubmissionChannel.Queue,
      duplicate: DuplicateKind.InboxRedelivery,
    });

    expect(
      await valueOf(duplicatesMetricName, { type: 'idempotent_replay' }),
    ).toBe(1);
    expect(
      await valueOf(duplicatesMetricName, { type: 'inbox_redelivery' }),
    ).toBe(1);
    expect(await valuesOf(transactionsMetricName)).toEqual([]);
  });

  it('logs each submission with its ids, status and duration, and no amount', () => {
    telemetry.transactionSubmitted(submission);

    expect(logged).toEqual([
      { message: 'Wager transaction submitted', ...submission },
    ]);
    expect(JSON.stringify(logged)).not.toContain('amount');
  });

  it('counts retries by source with how many were scheduled', async () => {
    telemetry.retryScheduled(RetrySource.Queue, 1);
    telemetry.retryScheduled(RetrySource.Outbox, 3);
    telemetry.retryScheduled(RetrySource.PendingReference, 2);

    expect(await valueOf(retriesMetricName, { source: 'queue' })).toBe(1);
    expect(await valueOf(retriesMetricName, { source: 'outbox' })).toBe(3);
    expect(
      await valueOf(retriesMetricName, { source: 'pending_reference' }),
    ).toBe(2);
  });

  it('counts dead letters by reason and lock conflicts by code', async () => {
    telemetry.deadLettered('INVALID_MESSAGE');
    telemetry.deadLettered('INVALID_MESSAGE');
    telemetry.lockConflict(LockConflictCode.DatabaseLock);

    expect(
      await valueOf(deadLettersMetricName, { reason: 'INVALID_MESSAGE' }),
    ).toBe(2);
    expect(
      await valueOf(lockConflictsMetricName, { code: 'database_lock' }),
    ).toBe(1);
  });

  it('exposes every known duplicate type, retry source and lock conflict at zero before anything happens', async () => {
    const text = await registry.metrics();

    for (const line of [
      'wagering_duplicates_total{type="idempotent_replay"} 0',
      'wagering_duplicates_total{type="inbox_redelivery"} 0',
      'wagering_retries_total{source="queue"} 0',
      'wagering_retries_total{source="outbox"} 0',
      'wagering_retries_total{source="pending_reference"} 0',
      'wagering_lock_conflicts_total{code="concurrent_wallet_update"} 0',
      'wagering_lock_conflicts_total{code="database_lock"} 0',
    ]) {
      expect(text).toContain(line);
    }
  });

  it('observes the publication lag of each event in seconds', async () => {
    telemetry.eventsPublished([200, 1_500]);

    expect(await valueOf(`${publicationLagMetricName}`, { le: 0.25 })).toBe(1);
    expect(await valueOf(`${publicationLagMetricName}`, { le: 2.5 })).toBe(2);
  });
});
