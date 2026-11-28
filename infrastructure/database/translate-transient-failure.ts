import {
  ConnectionException,
  DeadlockException,
  LockWaitTimeoutException,
} from '@mikro-orm/postgresql';
import { TemporarilyUnavailableError } from '../../src/core/application/errors/temporarily-unavailable.error.js';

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

function codeOf(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const { code } = error as { code: unknown };
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

export function isTransientDatabaseFailure(error: unknown): boolean {
  if (
    error instanceof ConnectionException ||
    error instanceof DeadlockException ||
    error instanceof LockWaitTimeoutException
  ) {
    return true;
  }
  const code = codeOf(error);
  return (
    code !== undefined &&
    (networkErrorCodes.has(code) ||
      transientPostgresStates.has(code) ||
      code.startsWith(connectionExceptionStatePrefix))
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
