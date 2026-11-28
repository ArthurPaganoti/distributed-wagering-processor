import type { InferEntity } from '@mikro-orm/postgresql';
import { WalletLedgerEntry } from '../../../src/modules/wallet/domain/entities/wallet-ledger-entry.js';
import type { LedgerDirection } from '../../../src/modules/wallet/domain/value-objects/ledger-direction.js';
import type { WalletLedgerEntryRecord } from '../records/wallet-ledger-entry.record.js';
import { moneyFromColumns } from './money-columns.js';

export type WalletLedgerEntryRow = InferEntity<typeof WalletLedgerEntryRecord>;

export function walletLedgerEntryToRow(
  entry: WalletLedgerEntry,
): WalletLedgerEntryRow {
  return {
    id: entry.id,
    walletId: entry.walletId,
    transactionId: entry.transactionId,
    direction: entry.direction,
    amount: entry.money.amount,
    currency: entry.money.currency,
    balanceBefore: entry.balanceBefore.amount,
    balanceAfter: entry.balanceAfter.amount,
    walletVersion: entry.walletVersion,
    createdAt: entry.createdAt,
  };
}

export function walletLedgerEntryFromRow(
  row: WalletLedgerEntryRow,
): WalletLedgerEntry {
  const moneyInRowCurrency = (amount: string) =>
    moneyFromColumns(amount, row.currency);

  return WalletLedgerEntry.rehydrate({
    id: row.id,
    walletId: row.walletId,
    transactionId: row.transactionId,
    direction: row.direction as LedgerDirection,
    money: moneyInRowCurrency(row.amount),
    balanceBefore: moneyInRowCurrency(row.balanceBefore),
    balanceAfter: moneyInRowCurrency(row.balanceAfter),
    walletVersion: row.walletVersion,
    createdAt: row.createdAt,
  });
}
