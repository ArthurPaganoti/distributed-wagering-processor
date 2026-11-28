import type { AuthenticatedRequest } from './authentication.guard.js';

export function authenticatedProviderIdOf(
  request: Pick<AuthenticatedRequest, 'callerIdentity'>,
): string | undefined {
  return request.callerIdentity?.providerId;
}
