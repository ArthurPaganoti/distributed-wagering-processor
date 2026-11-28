import {
  ConnectionException,
  DeadlockException,
  ForeignKeyConstraintViolationException,
  LockWaitTimeoutException,
  UniqueConstraintViolationException,
} from '@mikro-orm/postgresql';
import { describe, expect, it } from 'bun:test';
import {
  isLockConflict,
  isTransientDatabaseFailure,
  translateTransientFailure,
} from '../../../../infrastructure/database/translate-transient-failure.js';
import {
  TemporarilyUnavailableError,
  TemporaryFailureReason,
} from '../../../../src/shared/application/errors/temporarily-unavailable.error.js';
import { rejectionOf } from '../../../support/rejection.js';

function withCode(code: unknown): Error {
  return Object.assign(new Error('failure'), { code });
}

describe('isTransientDatabaseFailure', () => {
  it.each([
    ['a lost connection', new ConnectionException(new Error('lost'))],
    ['a deadlock', new DeadlockException(new Error('deadlock'))],
    ['a lock wait timeout', new LockWaitTimeoutException(new Error('timeout'))],
  ])('treats %s as temporary', (_description, error) => {
    expect(isTransientDatabaseFailure(error)).toBe(true);
  });

  it.each([
    'ECONNREFUSED',
    'ECONNRESET',
    'ETIMEDOUT',
    'EPIPE',
    'ENOTFOUND',
    'EAI_AGAIN',
    'EHOSTUNREACH',
    'ENETUNREACH',
  ])('treats the network error %s as temporary', (code) => {
    expect(isTransientDatabaseFailure(withCode(code))).toBe(true);
  });

  it.each([
    '40001',
    '40P01',
    '55P03',
    '57P01',
    '57P02',
    '57P03',
    '08006',
    '08001',
  ])('treats the postgres state %s as temporary', (code) => {
    expect(isTransientDatabaseFailure(withCode(code))).toBe(true);
  });

  it('treats a network error wrapped in an aggregate error as temporary', () => {
    expect(
      isTransientDatabaseFailure(
        Object.assign(new AggregateError([], 'refused'), {
          code: 'ECONNREFUSED',
        }),
      ),
    ).toBe(true);
  });

  it.each([
    [
      'a unique violation',
      new UniqueConstraintViolationException(new Error('unique')),
    ],
    [
      'a foreign key violation',
      new ForeignKeyConstraintViolationException(new Error('foreign key')),
    ],
    ['a check violation code', withCode('23514')],
    ['an error without a code', new Error('bug')],
    ['a code that is not text', withCode(57)],
    ['something that is not an error', 'failure'],
    ['nothing', null],
  ])('does not treat %s as temporary', (_description, error) => {
    expect(isTransientDatabaseFailure(error)).toBe(false);
  });
});

describe('translateTransientFailure', () => {
  it('returns what the work returns', async () => {
    expect(await translateTransientFailure(() => Promise.resolve(42))).toBe(42);
  });

  it('turns a temporary failure into a temporarily unavailable error that keeps the cause', async () => {
    const cause = withCode('ECONNREFUSED');

    const error = await rejectionOf(
      translateTransientFailure(() => Promise.reject(cause)),
    );

    expect(error).toBeInstanceOf(TemporarilyUnavailableError);
    expect((error as TemporarilyUnavailableError).dependency).toBe('database');
    expect((error as TemporarilyUnavailableError).cause).toBe(cause);
  });

  it('lets any other failure through unchanged', async () => {
    const failure = new UniqueConstraintViolationException(new Error('unique'));

    expect(
      await rejectionOf(
        translateTransientFailure(() => Promise.reject(failure)),
      ),
    ).toBe(failure);
  });

  it.each([
    ['a deadlock', '40P01'],
    ['a serialization failure', '40001'],
    ['a lock that was not available', '55P03'],
  ])('marks %s as a lock conflict', async (_description, code) => {
    const error = await rejectionOf(
      translateTransientFailure(() =>
        Promise.reject(Object.assign(new Error('lock'), { code })),
      ),
    );

    expect(error).toBeInstanceOf(TemporarilyUnavailableError);
    expect((error as TemporarilyUnavailableError).reason).toBe(
      TemporaryFailureReason.LockConflict,
    );
    expect((error as TemporarilyUnavailableError).isLockConflict()).toBe(true);
    expect(isLockConflict(Object.assign(new Error('lock'), { code }))).toBe(
      true,
    );
  });

  it('marks a lost connection as a connection failure, not a lock conflict', async () => {
    const error = await rejectionOf(
      translateTransientFailure(() =>
        Promise.reject(
          Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }),
        ),
      ),
    );

    expect((error as TemporarilyUnavailableError).reason).toBe(
      TemporaryFailureReason.Connection,
    );
    expect((error as TemporarilyUnavailableError).isLockConflict()).toBe(false);
    expect(isLockConflict(new Error('no code'))).toBe(false);
  });

  it('marks the lock exceptions of the orm as lock conflicts', () => {
    const cause = new Error('lock');

    expect(isLockConflict(new DeadlockException(cause))).toBe(true);
    expect(isLockConflict(new LockWaitTimeoutException(cause))).toBe(true);
    expect(isLockConflict(new ConnectionException(cause))).toBe(false);
  });
});
