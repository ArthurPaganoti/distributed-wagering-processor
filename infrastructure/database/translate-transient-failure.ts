import {
  ConnectionException,
  DeadlockException,
  LockWaitTimeoutException,
} from '@mikro-orm/postgresql';
import { TemporarilyUnavailableError } from '../../src/core/application/errors/temporarily-unavailable.error.js';
import { errorCodeOf } from '../../src/core/errors/error-code-of.js';

const networkErrorCodes: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
]);

const transientPostgresStates: ReadonlySet<string> = new Set([
  '40001',
  '40P01',
  '55P03',
  '57P01',
  '57P02',
  '57P03',
]);

const connectionExceptionStatePrefix = '08';

export function isTransientDatabaseFailure(error: unknown): boolean {
  const isTransientException =
    error instanceof ConnectionException ||
    error instanceof DeadlockException ||
    error instanceof LockWaitTimeoutException;

  if (isTransientException) {
    return true;
  }

  const code = errorCodeOf(error);

  if (code === undefined) {
    return false;
  }

  return (
    networkErrorCodes.has(code) ||
    transientPostgresStates.has(code) ||
    code.startsWith(connectionExceptionStatePrefix)
  );
}

export async function translateTransientFailure<Result>(
  work: () => Promise<Result>,
): Promise<Result> {
  try {
    return await work();
  } catch (error) {
    if (isTransientDatabaseFailure(error)) {
      throw new TemporarilyUnavailableError('database', error);
    }

    throw error;
  }
}
