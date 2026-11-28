import { InvalidEventSourceError } from '../../../../core/domain/events/errors/invalid-event-source.error.js';
import {
  type EventContext,
  IntegrationEvent,
} from '../../../../core/domain/events/integration-event.js';
import type { MoneyProps } from '../../../../core/domain/money/money.js';
import type { LedgerDirection } from '../ledger-direction.js';
import type { WalletLedgerEntry } from '../wallet-ledger-entry.js';
import type { Wallet } from '../wallet.js';

export interface WalletBalanceChangedData {
  readonly walletId: string;
  readonly transactionId: string;
  readonly direction: LedgerDirection;
  readonly money: MoneyProps;
  readonly balanceBefore: MoneyProps;
  readonly balanceAfter: MoneyProps;
  readonly walletVersion: number;
}

const eventType = 'WalletBalanceChanged';

export class WalletBalanceChanged extends IntegrationEvent<WalletBalanceChangedData> {
  readonly eventType = eventType;
  readonly version = 1;

  static from(
    wallet: Wallet,
    entry: WalletLedgerEntry,
    context: EventContext,
  ): WalletBalanceChanged {
    if (entry.walletId !== wallet.id) {
      throw new InvalidEventSourceError(
        eventType,
        `the ledger entry ${entry.id} belongs to wallet ${entry.walletId}, not to wallet ${wallet.id}`,
      );
    }

    if (entry.walletVersion !== wallet.version) {
      throw new InvalidEventSourceError(
        eventType,
        `the ledger entry ${entry.id} is version ${String(entry.walletVersion)}, but wallet ${wallet.id} is at version ${String(wallet.version)}`,
      );
    }

    return new WalletBalanceChanged({
      ...context,
      aggregateId: wallet.id,
      data: {
        walletId: wallet.id,
        transactionId: entry.transactionId,
        direction: entry.direction,
        money: entry.money.toJSON(),
        balanceBefore: entry.balanceBefore.toJSON(),
        balanceAfter: entry.balanceAfter.toJSON(),
        walletVersion: entry.walletVersion,
      },
    });
  }
}
