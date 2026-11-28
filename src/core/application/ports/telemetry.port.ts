export const SubmissionChannel = {
  Http: 'http',
  Queue: 'queue',
} as const;

export type SubmissionChannel =
  (typeof SubmissionChannel)[keyof typeof SubmissionChannel];

export const DuplicateKind = {
  IdempotentReplay: 'idempotent_replay',
  InboxRedelivery: 'inbox_redelivery',
} as const;

export type DuplicateKind = (typeof DuplicateKind)[keyof typeof DuplicateKind];

export const RetrySource = {
  Queue: 'queue',
  Outbox: 'outbox',
  PendingReference: 'pending_reference',
} as const;

export type RetrySource = (typeof RetrySource)[keyof typeof RetrySource];

export const LockConflictCode = {
  ConcurrentWalletUpdate: 'concurrent_wallet_update',
  DatabaseLock: 'database_lock',
} as const;

export type LockConflictCode =
  (typeof LockConflictCode)[keyof typeof LockConflictCode];

export interface TransactionSubmission {
  readonly transactionId: string;
  readonly walletId: string;
  readonly providerId: string;
  readonly kind: string;
  readonly status: string;
  readonly failureCode: string | undefined;
  readonly channel: SubmissionChannel;
  readonly duplicate: DuplicateKind | undefined;
  readonly durationMilliseconds: number;
}

export abstract class TelemetryPort {
  abstract transactionSubmitted(submission: TransactionSubmission): void;

  abstract retryScheduled(source: RetrySource, count: number): void;

  abstract deadLettered(reason: string): void;

  abstract lockConflict(code: LockConflictCode): void;

  abstract eventsPublished(lagsInMilliseconds: readonly number[]): void;
}
