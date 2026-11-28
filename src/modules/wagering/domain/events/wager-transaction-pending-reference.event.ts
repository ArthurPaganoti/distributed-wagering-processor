import {
  type EventContext,
  IntegrationEvent,
} from '../../../../integration/contracts/integration-event.js';
import type { WagerTransaction } from '../entities/wager-transaction.js';
import { WagerTransactionStatus } from '../value-objects/wager-transaction-status.js';
import { assertTransactionStatus } from './assert-transaction-status.js';
import {
  describeWagerTransaction,
  type WagerTransactionEventData,
} from './wager-transaction-event-data.js';

type WagerTransactionPendingReferenceData = WagerTransactionEventData;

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
