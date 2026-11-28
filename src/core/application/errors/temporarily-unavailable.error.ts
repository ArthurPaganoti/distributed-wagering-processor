import { ApplicationError } from '../../errors/application.error.js';

export const TemporaryFailureReason = {
  Connection: 'connection',
  LockConflict: 'lock_conflict',
} as const;

export type TemporaryFailureReason =
  (typeof TemporaryFailureReason)[keyof typeof TemporaryFailureReason];

export class TemporarilyUnavailableError extends ApplicationError {
  constructor(
    readonly dependency: string,
    cause: unknown,
    readonly reason: TemporaryFailureReason = TemporaryFailureReason.Connection,
  ) {
    super(
      'TEMPORARILY_UNAVAILABLE',
      `The ${dependency} is temporarily unavailable`,
    );
    this.cause = cause;
  }

  isLockConflict(): boolean {
    return this.reason === TemporaryFailureReason.LockConflict;
  }
}
