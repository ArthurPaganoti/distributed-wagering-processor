import { DomainError } from '../../../errors/domain.error.js';

export class CurrencyMismatchError extends DomainError {
  constructor(
    readonly expectedCurrency: string,
    readonly receivedCurrency: string,
  ) {
    super(
      'CURRENCY_MISMATCH',
      `Currency mismatch: expected ${expectedCurrency} but received ${receivedCurrency}`,
    );
  }
}
