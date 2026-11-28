import { InvalidEventSourceError } from '../../../../integration/contracts/errors/invalid-event-source.error.js';
import type { WagerTransaction } from '../entities/wager-transaction.js';
import type { WagerTransactionStatus } from '../value-objects/wager-transaction-status.js';

export function assertTransactionStatus(
  eventType: string,
  transaction: WagerTransaction,
  expectedStatus: WagerTransactionStatus,
): void {
  if (transaction.status !== expectedStatus) {
    throw new InvalidEventSourceError(
      eventType,
      `transaction ${transaction.id} is ${transaction.status}, not ${expectedStatus}`,
    );
  }
}
