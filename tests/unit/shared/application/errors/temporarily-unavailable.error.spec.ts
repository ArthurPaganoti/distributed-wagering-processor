import { describe, expect, it } from 'bun:test';
import { TemporarilyUnavailableError } from '../../../../../src/shared/application/errors/temporarily-unavailable.error.js';
import { ApplicationError } from '../../../../../src/shared/errors/application.error.js';

describe('TemporarilyUnavailableError', () => {
  it('carries a stable code, the dependency and the original error', () => {
    const cause = new Error('connection refused');

    const error = new TemporarilyUnavailableError('database', cause);

    expect(error).toBeInstanceOf(ApplicationError);
    expect(error.name).toBe('TemporarilyUnavailableError');
    expect(error.code).toBe('TEMPORARILY_UNAVAILABLE');
    expect(error.dependency).toBe('database');
    expect(error.cause).toBe(cause);
    expect(error.message).toBe('The database is temporarily unavailable');
  });
});
