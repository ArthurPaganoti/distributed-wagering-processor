import { InvalidEventSourceError } from '../../../../core/domain/events/errors/invalid-event-source.error.js';
import type { WagerTransaction } from '../wager-transaction.js';
import type { WagerTransactionStatus } from '../wager-transaction-status.js';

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
