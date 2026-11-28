import { describe, expect, it } from 'bun:test';
import { ProviderMismatchError } from '../../../../../src/shared/application/errors/provider-mismatch.error.js';
import { ApplicationError } from '../../../../../src/shared/errors/application.error.js';

describe('ProviderMismatchError', () => {
  it('carries a stable code and both providers', () => {
    const error = new ProviderMismatchError('provider-a', 'provider-b');

    expect(error).toBeInstanceOf(ApplicationError);
    expect(error.name).toBe('ProviderMismatchError');
    expect(error.code).toBe('AUTH_PROVIDER_MISMATCH');
    expect(error.authenticatedProviderId).toBe('provider-a');
    expect(error.requestedProviderId).toBe('provider-b');
    expect(error.message).toBe(
      'The caller is authenticated as provider provider-a but acted for provider provider-b',
    );
  });
});
