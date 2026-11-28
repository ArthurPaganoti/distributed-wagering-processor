import { describe, expect, it } from 'bun:test';
import {
  DisabledProviderIdentityAdapter,
  trustedCallerSubject,
} from '../../../../infrastructure/authentication/disabled-provider-identity.adapter.js';
import { authorizationScopes } from '../../../../src/shared/application/ports/provider-identity.port.js';

describe('DisabledProviderIdentityAdapter', () => {
  const adapter = new DisabledProviderIdentityAdapter();

  it('treats a request without credentials as a trusted caller', async () => {
    const callerIdentity = await adapter.authenticate();

    expect(callerIdentity.subject).toBe(trustedCallerSubject);
  });

  it('does not bind the caller to any provider', async () => {
    const callerIdentity = await adapter.authenticate();

    expect(callerIdentity.providerId).toBeUndefined();
  });

  it('grants every authorization scope', async () => {
    const callerIdentity = await adapter.authenticate();

    expect([...callerIdentity.scopes].sort()).toEqual(
      [...authorizationScopes].sort(),
    );
  });

  it('returns a new set of scopes on every call', async () => {
    const firstIdentity = await adapter.authenticate();
    const secondIdentity = await adapter.authenticate();

    expect(firstIdentity.scopes).not.toBe(secondIdentity.scopes);
  });
});
