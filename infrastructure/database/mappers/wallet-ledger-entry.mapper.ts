import type { InferEntity } from '@mikro-orm/postgresql';
import { Money } from '../../../src/core/domain/money/money.js';
import type { LedgerDirection } from '../../../src/modules/wallet/domain/ledger-direction.js';
import { WalletLedgerEntry } from '../../../src/modules/wallet/domain/wallet-ledger-entry.js';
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

export function walletLedgerEntryFromRow(
  row: WalletLedgerEntryRow,
): WalletLedgerEntry {
  const money = (amount: string) =>
    Money.from({ amount, currency: row.currency });
  return WalletLedgerEntry.rehydrate({
    id: row.id,
    walletId: row.walletId,
    transactionId: row.transactionId,
    direction: row.direction as LedgerDirection,
    money: money(row.amount),
    balanceBefore: money(row.balanceBefore),
    balanceAfter: money(row.balanceAfter),
    walletVersion: row.walletVersion,
    createdAt: row.createdAt,
  });
}
