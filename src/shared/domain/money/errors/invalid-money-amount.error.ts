import { describeReceivedValue } from '../../../errors/describe-received-value.js';
import { DomainError } from '../../../errors/domain.error.js';

export class InvalidMoneyAmountError extends DomainError {
  constructor(readonly receivedAmount: unknown) {
    super(
      'INVALID_AMOUNT',
      `Invalid amount ${describeReceivedValue(receivedAmount)}: expected a non-negative decimal string with up to 2 decimal places, such as "25.00"`,
    );
  }
}
