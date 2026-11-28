import {
  ForbiddenException,
  type HttpException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host.js';
import { describe, expect, it } from 'bun:test';
import {
  type AuthenticatedRequest,
  AuthenticationGuard,
} from '../../../../../../../src/shared/adapters/inbound/http/authentication/authentication.guard.js';
import { Public } from '../../../../../../../src/shared/adapters/inbound/http/authentication/public.decorator.js';
import { RequiredScopes } from '../../../../../../../src/shared/adapters/inbound/http/authentication/required-scopes.decorator.js';
import {
  type AuthenticationRequest,
  type CallerIdentity,
  ProviderIdentityPort,
} from '../../../../../../../src/shared/application/ports/provider-identity.port.js';

class FixedProviderIdentity extends ProviderIdentityPort {
  readonly receivedRequests: AuthenticationRequest[] = [];

  constructor(private readonly callerIdentity: CallerIdentity | undefined) {
    super();
  }

  authenticate(request: AuthenticationRequest) {
    this.receivedRequests.push(request);

    return Promise.resolve(this.callerIdentity);
  }
}

class ExampleController {
  protectedRoute(): void {}

  @Public()
  publicRoute(): void {}

  @RequiredScopes('wallets:write')
  walletWritingRoute(): void {}

  @RequiredScopes('wallets:write', 'reconciliation:run')
  reconciliationRoute(): void {}
}

@Public()
class PublicController {
  anyRoute(): void {}
}

@RequiredScopes('wagering:read')
class ScopedController {
  inheritedScopeRoute(): void {}

  @RequiredScopes('wallets:read')
  overriddenScopeRoute(): void {}
}

const providerIdentity: CallerIdentity = {
  subject: 'service-account-provider-a',
  providerId: 'provider-a',
  scopes: new Set(['wallets:write', 'wagering:read']),
};

function contextFor<Controller extends object>(
  controllerClass: new () => Controller,
  routeName: keyof Controller & string,
  request: AuthenticatedRequest,
): ExecutionContextHost {
  const routeHandlers = controllerClass.prototype as Record<string, () => void>;
  const context = new ExecutionContextHost([request, {}, () => {}]);

  context.setType('http');
  context.getClass = () => controllerClass as never;
  context.getHandler = () => routeHandlers[routeName] as () => void;

  return context;
}

function guardWith(callerIdentity: CallerIdentity | undefined) {
  const identity = new FixedProviderIdentity(callerIdentity);

  return {
    identity,
    guard: new AuthenticationGuard(new Reflector(), identity),
  };
}

async function captureHttpException(
  action: () => Promise<unknown>,
): Promise<HttpException> {
  try {
    await action();
  } catch (error) {
    return error as HttpException;
  }

  throw new Error('Expected the guard to reject the request');
}

describe('AuthenticationGuard', () => {
  it('lets a public route through without asking for an identity', async () => {
    const { identity, guard } = guardWith(undefined);
    const request: AuthenticatedRequest = { headers: {} };

    const allowed = await guard.canActivate(
      contextFor(ExampleController, 'publicRoute', request),
    );

    expect(allowed).toBe(true);
    expect(identity.receivedRequests).toHaveLength(0);
  });

  it('lets every route of a public controller through', async () => {
    const { identity, guard } = guardWith(undefined);

    const allowed = await guard.canActivate(
      contextFor(PublicController, 'anyRoute', {
        headers: {},
      }),
    );

    expect(allowed).toBe(true);
    expect(identity.receivedRequests).toHaveLength(0);
  });

  it('rejects a protected route with unauthorized when there is no identity', async () => {
    const { guard } = guardWith(undefined);

    const exception = await captureHttpException(() =>
      guard.canActivate(
        contextFor(ExampleController, 'protectedRoute', { headers: {} }),
      ),
    );

    expect(exception).toBeInstanceOf(UnauthorizedException);
    expect(exception.getResponse()).toEqual({
      code: 'AUTH_UNAUTHENTICATED',
      message: 'Missing, invalid or expired credentials',
    });
  });

  it('passes the authorization header to the identity port', async () => {
    const { identity, guard } = guardWith(providerIdentity);

    await guard.canActivate(
      contextFor(ExampleController, 'protectedRoute', {
        headers: { authorization: 'Bearer token' },
      }),
    );

    expect(identity.receivedRequests).toEqual([
      { authorizationHeader: 'Bearer token' },
    ]);
  });

  it('ignores an authorization header sent more than once', async () => {
    const { identity, guard } = guardWith(providerIdentity);

    await guard.canActivate(
      contextFor(ExampleController, 'protectedRoute', {
        headers: { authorization: ['Bearer first', 'Bearer second'] },
      }),
    );

    expect(identity.receivedRequests).toEqual([
      { authorizationHeader: undefined },
    ]);
  });

  it('attaches the caller identity to the request of an allowed route', async () => {
    const { guard } = guardWith(providerIdentity);
    const request: AuthenticatedRequest = { headers: {} };

    const allowed = await guard.canActivate(
      contextFor(ExampleController, 'protectedRoute', request),
    );

    expect(allowed).toBe(true);
    expect(request.callerIdentity).toBe(providerIdentity);
  });

  it('allows a route when the caller has the required scope', async () => {
    const { guard } = guardWith(providerIdentity);

    const allowed = await guard.canActivate(
      contextFor(ExampleController, 'walletWritingRoute', { headers: {} }),
    );

    expect(allowed).toBe(true);
  });

  it('rejects a route with forbidden and lists the scopes the caller is missing', async () => {
    const { guard } = guardWith(providerIdentity);
    const request: AuthenticatedRequest = { headers: {} };

    const exception = await captureHttpException(() =>
      guard.canActivate(
        contextFor(ExampleController, 'reconciliationRoute', request),
      ),
    );

    expect(exception).toBeInstanceOf(ForbiddenException);
    expect(exception.getResponse()).toEqual({
      code: 'AUTH_FORBIDDEN',
      message: 'Missing required scopes: reconciliation:run',
    });
    expect(request.callerIdentity).toBeUndefined();
  });

  it('applies the scopes declared on the controller to its routes', async () => {
    const { guard } = guardWith({ ...providerIdentity, scopes: new Set() });

    const exception = await captureHttpException(() =>
      guard.canActivate(
        contextFor(ScopedController, 'inheritedScopeRoute', { headers: {} }),
      ),
    );

    expect(exception.getResponse()).toEqual({
      code: 'AUTH_FORBIDDEN',
      message: 'Missing required scopes: wagering:read',
    });
  });

  it('lets the scopes declared on a route override the ones on the controller', async () => {
    const { guard } = guardWith({
      ...providerIdentity,
      scopes: new Set(['wallets:read']),
    });

    const allowed = await guard.canActivate(
      contextFor(ScopedController, 'overriddenScopeRoute', { headers: {} }),
    );

    expect(allowed).toBe(true);
  });
});
