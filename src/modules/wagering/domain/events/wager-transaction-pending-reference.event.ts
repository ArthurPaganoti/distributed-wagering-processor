import {
  type EventContext,
  IntegrationEvent,
} from '../../../../core/domain/events/integration-event.js';
import type { WagerTransaction } from '../wager-transaction.js';
import { WagerTransactionStatus } from '../wager-transaction-status.js';
import { assertTransactionStatus } from './assert-transaction-status.js';
import {
  describeWagerTransaction,
  type WagerTransactionEventData,
} from './wager-transaction-event-data.js';

export type WagerTransactionPendingReferenceData = WagerTransactionEventData;

const eventType = 'WagerTransactionPendingReference';

export class WagerTransactionPendingReference extends IntegrationEvent<WagerTransactionPendingReferenceData> {
  readonly eventType = eventType;
  readonly version = 1;

  static from(
    transaction: WagerTransaction,
    context: EventContext,
  ): WagerTransactionPendingReference {
    assertTransactionStatus(
      eventType,
      transaction,
      WagerTransactionStatus.PendingReference,
    );
    return new WagerTransactionPendingReference({
      ...context,
      aggregateId: transaction.id,
      data: describeWagerTransaction(transaction),
    });
  }
}
