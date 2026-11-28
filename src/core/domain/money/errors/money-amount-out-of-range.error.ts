import { DomainError } from '../../../errors/domain.error.js';

export class MoneyAmountOutOfRangeError extends DomainError {
  constructor(readonly resultingAmount: string) {
    super(
      'AMOUNT_OUT_OF_RANGE',
      `The amount ${resultingAmount} is out of range: amounts go up to 999999999999999999.99 in either direction`,
    );
  }
}
