import { DomainError } from '../../../../shared/errors/domain.error.js';

export class ReservedProviderError extends DomainError {
  constructor(readonly providerId: string) {
    super(
      'RESERVED_PROVIDER',
      `The provider ${providerId} is reserved for internal transactions`,
    );
  }
}
