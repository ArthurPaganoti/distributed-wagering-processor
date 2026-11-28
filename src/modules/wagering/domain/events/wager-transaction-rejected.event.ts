import { InvalidEventSourceError } from '../../../../integration/contracts/errors/invalid-event-source.error.js';
import {
  type EventContext,
  IntegrationEvent,
} from '../../../../integration/contracts/integration-event.js';
import type { MoneyProps } from '../../../../shared/domain/money/money.js';
import type { WagerTransaction } from '../entities/wager-transaction.js';
import { RejectionCode } from '../value-objects/failure-code.js';
import { WagerTransactionStatus } from '../value-objects/wager-transaction-status.js';
import { assertTransactionStatus } from './assert-transaction-status.js';
import {
  describeWagerTransaction,
  type WagerTransactionEventData,
} from './wager-transaction-event-data.js';

export interface WagerTransactionRejectedData extends WagerTransactionEventData {
  readonly failureCode: RejectionCode;
  readonly balance: MoneyProps | null;
}

const eventType = 'WagerTransactionRejected';
const rejectionCodes: readonly string[] = Object.values(RejectionCode);

function isRejectionCode(code: string | undefined): code is RejectionCode {
  return code !== undefined && rejectionCodes.includes(code);
}

export class WagerTransactionRejected extends IntegrationEvent<WagerTransactionRejectedData> {
  readonly eventType = eventType;
  readonly version = 1;

  static from(
    transaction: WagerTransaction,
    context: EventContext,
  ): WagerTransactionRejected {
    assertTransactionStatus(
      eventType,
      transaction,
      WagerTransactionStatus.Rejected,
    );

    const { failureCode } = transaction;

    if (!isRejectionCode(failureCode)) {
      throw new InvalidEventSourceError(
        eventType,
        `transaction ${transaction.id} has no business rejection code`,
      );
    }

    return new WagerTransactionRejected({
      ...context,
      aggregateId: transaction.id,
      data: {
        ...describeWagerTransaction(transaction),
        failureCode,
        balance: transaction.observedBalance?.toJSON() ?? null,
      },
    });
  }
}
