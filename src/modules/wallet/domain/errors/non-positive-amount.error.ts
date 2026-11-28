import type { Money } from '../../../../shared/domain/money/money.js';
import { DomainError } from '../../../../shared/errors/domain.error.js';

export class NonPositiveAmountError extends DomainError {
  constructor(readonly receivedAmount: Money) {
    super(
      'NON_POSITIVE_AMOUNT',
      `A wallet movement needs an amount greater than zero, but received ${receivedAmount.toString()}`,
    );
  }
}
