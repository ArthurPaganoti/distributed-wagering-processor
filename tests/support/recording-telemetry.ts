import {
  type LogContextFields,
  LogContextPort,
} from '../../src/shared/application/ports/log-context.port.js';
import {
  type LockConflictCode,
  type RetrySource,
  TelemetryPort,
  type TransactionSubmission,
} from '../../src/shared/application/ports/telemetry.port.js';

export class RecordingTelemetry extends TelemetryPort {
  submissions: TransactionSubmission[] = [];
  retries: { source: RetrySource; count: number }[] = [];
  deadLetters: string[] = [];
  lockConflicts: LockConflictCode[] = [];
  publicationLags: number[] = [];

  transactionSubmitted(submission: TransactionSubmission): void {
    this.submissions.push(submission);
  }

  retryScheduled(source: RetrySource, count: number): void {
    this.retries.push({ source, count });
  }

  deadLettered(reason: string): void {
    this.deadLetters.push(reason);
  }

  lockConflict(code: LockConflictCode): void {
    this.lockConflicts.push(code);
  }

  eventsPublished(lagsInMilliseconds: readonly number[]): void {
    this.publicationLags.push(...lagsInMilliseconds);
  }
}

export class RecordingLogContext extends LogContextPort {
  opened: LogContextFields[] = [];

  run<Result>(fields: LogContextFields, work: () => Result): Result {
    this.opened.push(fields);

    return work();
  }
}
