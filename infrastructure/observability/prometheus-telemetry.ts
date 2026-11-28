import type { LoggerService } from '@nestjs/common';
import { Counter, Histogram, type Registry } from 'prom-client';
import {
  DuplicateKind,
  LockConflictCode,
  RetrySource,
  TelemetryPort,
  type TransactionSubmission,
} from '../../src/shared/application/ports/telemetry.port.js';

export const transactionsMetricName = 'wagering_transactions_total';
export const processingDurationMetricName =
  'wagering_transaction_processing_seconds';
export const duplicatesMetricName = 'wagering_duplicates_total';
export const retriesMetricName = 'wagering_retries_total';
export const deadLettersMetricName = 'wagering_dead_letter_messages_total';
export const lockConflictsMetricName = 'wagering_lock_conflicts_total';
export const publicationLagMetricName = 'outbox_publication_lag_seconds';

const millisecondsPerSecond = 1_000;
const processingDurationBuckets = [
  0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5,
];
const publicationLagBuckets = [
  0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 300,
];
const submissionLogMessage = 'Wager transaction submitted';
const nothing = 0;

function secondsOf(milliseconds: number): number {
  return milliseconds / millisecondsPerSecond;
}

export class PrometheusTelemetry extends TelemetryPort {
  private readonly transactions: Counter;
  private readonly processingDuration: Histogram;
  private readonly duplicates: Counter;
  private readonly retries: Counter;
  private readonly deadLetters: Counter;
  private readonly lockConflicts: Counter;
  private readonly publicationLag: Histogram;

  constructor(
    registry: Registry,
    private readonly logger: LoggerService,
  ) {
    super();

    const registers = [registry];

    this.transactions = new Counter({
      name: transactionsMetricName,
      help: 'Wager transactions submitted, by channel, kind and resulting status; replays are counted as duplicates instead',
      labelNames: ['channel', 'kind', 'status'],
      registers,
    });
    this.processingDuration = new Histogram({
      name: processingDurationMetricName,
      help: 'Time to process a submitted wager transaction, including its SQL transaction',
      labelNames: ['channel'],
      buckets: processingDurationBuckets,
      registers,
    });
    this.duplicates = new Counter({
      name: duplicatesMetricName,
      help: 'Duplicated submissions answered with the stored result, by type',
      labelNames: ['type'],
      registers,
    });
    this.retries = new Counter({
      name: retriesMetricName,
      help: 'Retries scheduled, by source',
      labelNames: ['source'],
      registers,
    });
    this.deadLetters = new Counter({
      name: deadLettersMetricName,
      help: 'Queue messages moved to the dead letter queue, by reason',
      labelNames: ['reason'],
      registers,
    });
    this.lockConflicts = new Counter({
      name: lockConflictsMetricName,
      help: 'Submissions that failed because of a lock conflict, by code',
      labelNames: ['code'],
      registers,
    });
    this.publicationLag = new Histogram({
      name: publicationLagMetricName,
      help: 'Time between an event being recorded in the outbox and its publication',
      buckets: publicationLagBuckets,
      registers,
    });

    this.startKnownSeriesAtZero();
  }

  transactionSubmitted(submission: TransactionSubmission): void {
    const { channel, kind, status, duplicate } = submission;

    this.processingDuration.observe(
      { channel },
      secondsOf(submission.durationMilliseconds),
    );

    if (duplicate === undefined) {
      this.transactions.inc({ channel, kind, status });
    } else {
      this.duplicates.inc({ type: duplicate });
    }

    this.logger.log(
      { message: submissionLogMessage, ...submission },
      PrometheusTelemetry.name,
    );
  }

  retryScheduled(source: RetrySource, count: number): void {
    this.retries.inc({ source }, count);
  }

  deadLettered(reason: string): void {
    this.deadLetters.inc({ reason });
  }

  lockConflict(code: LockConflictCode): void {
    this.lockConflicts.inc({ code });
  }

  private startKnownSeriesAtZero(): void {
    for (const type of Object.values(DuplicateKind)) {
      this.duplicates.inc({ type }, nothing);
    }

    for (const source of Object.values(RetrySource)) {
      this.retries.inc({ source }, nothing);
    }

    for (const code of Object.values(LockConflictCode)) {
      this.lockConflicts.inc({ code }, nothing);
    }
  }

  eventsPublished(lagsInMilliseconds: readonly number[]): void {
    for (const lag of lagsInMilliseconds) {
      this.publicationLag.observe(secondsOf(lag));
    }
  }
}
