export const authorizationScopes = [
  'wagering:write',
  'wagering:read',
  'wallets:write',
  'wallets:read',
  'reconciliation:run',
] as const;

export type AuthorizationScope = (typeof authorizationScopes)[number];

export interface CallerIdentity {
  readonly subject: string;
  readonly providerId: string | undefined;
  readonly scopes: ReadonlySet<AuthorizationScope>;
}

export interface AuthenticationRequest {
  readonly authorizationHeader: string | undefined;
}

export abstract class ProviderIdentityPort {
  abstract authenticate(
    request: AuthenticationRequest,
  ): Promise<CallerIdentity | undefined>;
}
