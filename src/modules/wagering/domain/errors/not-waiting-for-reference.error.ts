import { DomainError } from '../../../../shared/errors/domain.error.js';
import type { WagerTransactionStatus } from '../value-objects/wager-transaction-status.js';

export class NotWaitingForReferenceError extends DomainError {
  constructor(
    readonly transactionId: string,
    readonly currentStatus: WagerTransactionStatus,
  ) {
    super(
      'NOT_WAITING_FOR_REFERENCE',
      `Transaction ${transactionId} is ${currentStatus} and is not waiting for its reference`,
    );
  }
}
