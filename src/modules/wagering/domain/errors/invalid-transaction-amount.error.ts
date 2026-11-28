import type { Money } from '../../../../shared/domain/money/money.js';
import { DomainError } from '../../../../shared/errors/domain.error.js';
import type { WagerTransactionKind } from '../value-objects/wager-transaction-kind.js';

export class InvalidTransactionAmountError extends DomainError {
  constructor(
    readonly kind: WagerTransactionKind,
    readonly receivedAmount: Money,
  ) {
    super(
      'INVALID_TRANSACTION_AMOUNT',
      `The amount ${receivedAmount.toString()} is not valid for a transaction of kind ${kind}`,
    );
  }
}
