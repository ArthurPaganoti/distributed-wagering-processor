import { describe, expect, it } from 'bun:test';
import { authenticatedProviderIdOf } from '../../../../../../../src/shared/adapters/inbound/http/authentication/authenticated-provider-id-of.js';

describe('authenticatedProviderIdOf', () => {
  it('reads the provider of the authenticated caller', () => {
    expect(
      authenticatedProviderIdOf({
        callerIdentity: {
          subject: 'provider-a',
          providerId: 'provider-a',
          scopes: new Set(),
        },
      }),
    ).toBe('provider-a');
  });

  it('has no provider when the caller has none', () => {
    expect(
      authenticatedProviderIdOf({
        callerIdentity: {
          subject: 'trusted',
          providerId: undefined,
          scopes: new Set(),
        },
      }),
    ).toBeUndefined();
  });

  it('has no provider when nobody was authenticated', () => {
    expect(authenticatedProviderIdOf({})).toBeUndefined();
  });
});
