import type { Money } from '../../../../shared/domain/money/money.js';
import { DomainError } from '../../../../shared/errors/domain.error.js';

export class NegativeInitialBalanceError extends DomainError {
  constructor(readonly receivedBalance: Money) {
    super(
      'NEGATIVE_INITIAL_BALANCE',
      `A wallet cannot be opened with a negative balance, but received ${receivedBalance.toString()}`,
    );
  }
}
