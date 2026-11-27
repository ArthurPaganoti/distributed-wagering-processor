import { describe, expect, it } from 'bun:test';
import { InvalidConfigurationError } from '../../../../../infrastructure/configuration/errors/invalid-configuration.error.js';

describe('InvalidConfigurationError', () => {
  it('keeps the list of problems', () => {
    const error = new InvalidConfigurationError([
      'PORT: invalid',
      'POSTGRES_HOST: required',
    ]);

    expect(error.problems).toEqual([
      'PORT: invalid',
      'POSTGRES_HOST: required',
    ]);
  });

  it('builds a message that joins every problem', () => {
    const error = new InvalidConfigurationError([
      'PORT: invalid',
      'POSTGRES_HOST: required',
    ]);

    expect(error.message).toBe(
      'Invalid environment configuration: PORT: invalid; POSTGRES_HOST: required',
    );
  });

  it('is an error with its own name', () => {
    const error = new InvalidConfigurationError(['PORT: invalid']);

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('InvalidConfigurationError');
  });
});
