import { describeReceivedValue } from '../../../errors/describe-received-value.js';
import { DomainError } from '../../../errors/domain.error.js';

export class InvalidCurrencyError extends DomainError {
  constructor(readonly receivedCurrency: unknown) {
    super(
      'INVALID_CURRENCY',
      `Invalid currency ${describeReceivedValue(receivedCurrency)}: expected an ISO-4217 code with three uppercase letters, such as "BRL"`,
    );
  }
}
