import {
  ConnectionException,
  DeadlockException,
  ForeignKeyConstraintViolationException,
  LockWaitTimeoutException,
  UniqueConstraintViolationException,
} from '@mikro-orm/postgresql';
import { describe, expect, it } from 'bun:test';
import {
  isTransientDatabaseFailure,
  translateTransientFailure,
} from '../../../../infrastructure/database/translate-transient-failure.js';
import { TemporarilyUnavailableError } from '../../../../src/core/application/errors/temporarily-unavailable.error.js';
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
});
