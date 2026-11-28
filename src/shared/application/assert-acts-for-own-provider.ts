import { ProviderMismatchError } from './errors/provider-mismatch.error.js';

export function assertActsForOwnProvider(
  authenticatedProviderId: string | undefined,
  requestedProviderId: string,
): void {
  const actsForAnotherProvider =
    authenticatedProviderId !== undefined &&
    authenticatedProviderId !== requestedProviderId;

  if (actsForAnotherProvider) {
    throw new ProviderMismatchError(
      authenticatedProviderId,
      requestedProviderId,
    );
  }
}
