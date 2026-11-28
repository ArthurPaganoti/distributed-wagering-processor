import { SetMetadata } from '@nestjs/common';
import type { AuthorizationScope } from '../../../../application/ports/provider-identity.port.js';

export const requiredScopesMetadataKey = 'requiredScopes';

export const RequiredScopes = (...scopes: AuthorizationScope[]) =>
  SetMetadata(requiredScopesMetadataKey, scopes);
