import { ApplicationError } from '../../errors/application.error.js';

export class ProviderMismatchError extends ApplicationError {
  constructor(
    readonly authenticatedProviderId: string,
    readonly requestedProviderId: string,
  ) {
    super(
      'AUTH_PROVIDER_MISMATCH',
      `The caller is authenticated as provider ${authenticatedProviderId} but acted for provider ${requestedProviderId}`,
    );
  }
}
