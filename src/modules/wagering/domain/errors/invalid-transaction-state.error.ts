import { DomainError } from '../../../../shared/errors/domain.error.js';
import type { WagerTransactionStatus } from '../value-objects/wager-transaction-status.js';

export class InvalidTransactionStateError extends DomainError {
  constructor(
    readonly transactionId: string,
    readonly currentStatus: WagerTransactionStatus,
    readonly requestedStatus: WagerTransactionStatus,
  ) {
    super(
      'INVALID_TRANSACTION_STATE',
      `Transaction ${transactionId} cannot go from ${currentStatus} to ${requestedStatus}`,
    );
  }
}
