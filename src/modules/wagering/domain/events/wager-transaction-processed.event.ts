import { InvalidEventSourceError } from '../../../../integration/contracts/errors/invalid-event-source.error.js';
import {
  type EventContext,
  IntegrationEvent,
} from '../../../../integration/contracts/integration-event.js';
import type { MoneyProps } from '../../../../shared/domain/money/money.js';
import type { WagerTransaction } from '../entities/wager-transaction.js';
import { WagerTransactionStatus } from '../value-objects/wager-transaction-status.js';
import { assertTransactionStatus } from './assert-transaction-status.js';
import {
  describeWagerTransaction,
  type WagerTransactionEventData,
} from './wager-transaction-event-data.js';

export interface WagerTransactionProcessedData extends WagerTransactionEventData {
  readonly referenceTransactionId: string | null;
  readonly balance: MoneyProps;
  readonly processedAt: string;
}

const eventType = 'WagerTransactionProcessed';

export class WagerTransactionProcessed extends IntegrationEvent<WagerTransactionProcessedData> {
  readonly eventType = eventType;
  readonly version = 1;

  static from(
    transaction: WagerTransaction,
    context: EventContext,
  ): WagerTransactionProcessed {
    assertTransactionStatus(
      eventType,
      transaction,
      WagerTransactionStatus.Processed,
    );

    const { observedBalance, processedAt } = transaction;

    if (observedBalance === undefined || processedAt === undefined) {
      throw new InvalidEventSourceError(
        eventType,
        `transaction ${transaction.id} has no recorded balance or processing time`,
      );
    }

    return new WagerTransactionProcessed({
      ...context,
      aggregateId: transaction.id,
      data: {
        ...describeWagerTransaction(transaction),
        referenceTransactionId: transaction.referenceTransactionId ?? null,
        balance: observedBalance.toJSON(),
        processedAt: processedAt.toISOString(),
      },
    });
  }
}
