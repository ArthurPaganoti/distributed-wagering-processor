import { DomainError } from '../../../errors/domain.error.js';
import { maximumAmount } from '../money-limits.js';

export class MoneyAmountOutOfRangeError extends DomainError {
  constructor(readonly resultingAmount: string) {
    super(
      'AMOUNT_OUT_OF_RANGE',
      `The amount ${resultingAmount} is out of range: amounts go up to ${maximumAmount} in either direction`,
    );
  }
}
