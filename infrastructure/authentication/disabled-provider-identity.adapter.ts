import {
  authorizationScopes,
  type CallerIdentity,
  ProviderIdentityPort,
} from '../../src/shared/application/ports/provider-identity.port.js';

export const trustedCallerSubject = 'trusted-caller';

export class DisabledProviderIdentityAdapter extends ProviderIdentityPort {
  authenticate(): Promise<CallerIdentity> {
    return Promise.resolve({
      subject: trustedCallerSubject,
      providerId: undefined,
      scopes: new Set(authorizationScopes),
    });
  }
}
