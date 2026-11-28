import type { InferEntity } from '@mikro-orm/postgresql';
import type { WalletLedgerEntry } from '../../../src/modules/wallet/domain/wallet-ledger-entry.js';
import type { WalletLedgerEntryRecord } from '../records/wallet-ledger-entry.record.js';

export type WalletLedgerEntryRow = InferEntity<typeof WalletLedgerEntryRecord>;

export function walletLedgerEntryToRow(
  entry: WalletLedgerEntry,
): WalletLedgerEntryRow {
  return {
    id: entry.id,
    walletId: entry.walletId,
    transactionId: entry.transactionId,
    direction: entry.direction,
    amount: entry.money.toJSON().amount,
    currency: entry.money.currency,
    balanceBefore: entry.balanceBefore.toJSON().amount,
    balanceAfter: entry.balanceAfter.toJSON().amount,
    walletVersion: entry.walletVersion,
    createdAt: entry.createdAt,
  };
}
