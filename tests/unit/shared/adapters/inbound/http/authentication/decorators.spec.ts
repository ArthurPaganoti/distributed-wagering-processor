import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'bun:test';
import {
  Public,
  publicRouteMetadataKey,
} from '../../../../../../../src/shared/adapters/inbound/http/authentication/public.decorator.js';
import {
  RequiredScopes,
  requiredScopesMetadataKey,
} from '../../../../../../../src/shared/adapters/inbound/http/authentication/required-scopes.decorator.js';

class DecoratedController {
  @Public()
  publicRoute(): void {}

  @RequiredScopes('wallets:read', 'wallets:write')
  scopedRoute(): void {}

  plainRoute(): void {}
}

const reflector = new Reflector();

const routeHandlers = DecoratedController.prototype as unknown as Record<
  string,
  () => void
>;

describe('Public', () => {
  it('marks a route as public', () => {
    expect(
      reflector.get(
        publicRouteMetadataKey,
        routeHandlers.publicRoute as () => void,
      ),
    ).toBe(true);
  });

  it('leaves undecorated routes without the public mark', () => {
    expect(
      reflector.get(
        publicRouteMetadataKey,
        routeHandlers.plainRoute as () => void,
      ),
    ).toBeUndefined();
  });
});

describe('RequiredScopes', () => {
  it('stores the scopes a route requires in the order they were declared', () => {
    expect(
      reflector.get(
        requiredScopesMetadataKey,
        routeHandlers.scopedRoute as () => void,
      ),
    ).toEqual(['wallets:read', 'wallets:write']);
  });

  it('leaves undecorated routes without required scopes', () => {
    expect(
      reflector.get(
        requiredScopesMetadataKey,
        routeHandlers.plainRoute as () => void,
      ),
    ).toBeUndefined();
  });
});
