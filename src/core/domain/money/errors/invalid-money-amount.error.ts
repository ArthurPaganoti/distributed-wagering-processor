import { DomainError } from '../../../errors/domain.error.js';

export class InvalidMoneyAmountError extends DomainError {
  constructor(readonly receivedAmount: unknown) {
    super(
      'INVALID_AMOUNT',
      `Invalid amount ${JSON.stringify(receivedAmount) ?? String(receivedAmount)}: expected a non-negative decimal string with up to 2 decimal places, such as "25.00"`,
    );
  }
}
