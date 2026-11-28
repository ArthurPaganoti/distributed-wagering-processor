import type { Money } from '../../../../core/domain/money/money.js';
import { DomainError } from '../../../../core/errors/domain.error.js';
import type { WagerTransactionKind } from '../wager-transaction-kind.js';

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
