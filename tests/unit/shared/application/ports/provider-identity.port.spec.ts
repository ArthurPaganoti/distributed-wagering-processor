import { describe, expect, it } from 'bun:test';
import { authorizationScopes } from '../../../../../src/shared/application/ports/provider-identity.port.js';

describe('authorizationScopes', () => {
  it('lists one scope per responsibility', () => {
    expect(authorizationScopes).toEqual([
      'wagering:write',
      'wagering:read',
      'wallets:write',
      'wallets:read',
      'reconciliation:run',
    ]);
  });
});
