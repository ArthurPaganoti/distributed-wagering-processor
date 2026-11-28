import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  type AuthorizationScope,
  type CallerIdentity,
  ProviderIdentityPort,
} from '../../../../application/ports/provider-identity.port.js';
import {
  forbiddenCode,
  unauthenticatedCode,
} from '../errors/http-status-by-error-code.js';
import { publicRouteMetadataKey } from './public.decorator.js';
import { requiredScopesMetadataKey } from './required-scopes.decorator.js';

export interface AuthenticatedRequest {
  headers: Record<string, string | string[] | undefined>;
  callerIdentity?: CallerIdentity;
}

@Injectable()
export class AuthenticationGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly providerIdentity: ProviderIdentityPort,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const metadataTargets = [context.getHandler(), context.getClass()];

    const isPublicRoute = this.reflector.getAllAndOverride<boolean>(
      publicRouteMetadataKey,
      metadataTargets,
    );

    if (isPublicRoute) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const receivedHeader = request.headers.authorization;
    const authorizationHeader =
      typeof receivedHeader === 'string' ? receivedHeader : undefined;

    const callerIdentity = await this.providerIdentity.authenticate({
      authorizationHeader,
    });

    if (callerIdentity === undefined) {
      throw new UnauthorizedException({
        code: unauthenticatedCode,
        message: 'Missing, invalid or expired credentials',
      });
    }

    const requiredScopes =
      this.reflector.getAllAndOverride<AuthorizationScope[]>(
        requiredScopesMetadataKey,
        metadataTargets,
      ) ?? [];

    const missingScopes = requiredScopes.filter(
      (scope) => !callerIdentity.scopes.has(scope),
    );

    if (missingScopes.length > 0) {
      throw new ForbiddenException({
        code: forbiddenCode,
        message: `Missing required scopes: ${missingScopes.join(', ')}`,
      });
    }

    request.callerIdentity = callerIdentity;

    return true;
  }
}
