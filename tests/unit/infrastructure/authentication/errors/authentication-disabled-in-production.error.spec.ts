import { describe, expect, it } from 'bun:test';
import { AuthenticationDisabledInProductionError } from '../../../../../infrastructure/authentication/errors/authentication-disabled-in-production.error.js';

describe('AuthenticationDisabledInProductionError', () => {
  it('explains why the application refuses to start', () => {
    const error = new AuthenticationDisabledInProductionError();

    expect(error.message).toBe(
      'AUTH_MODE=disabled is not allowed when NODE_ENV=production; enable a real identity provider before starting in production',
    );
  });

  it('is an error with its own name', () => {
    const error = new AuthenticationDisabledInProductionError();

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('AuthenticationDisabledInProductionError');
  });
});
