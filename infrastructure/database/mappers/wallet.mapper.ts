import type { InferEntity } from '@mikro-orm/postgresql';
import { Wallet } from '../../../src/modules/wallet/domain/entities/wallet.js';
import type { WalletRecord } from '../records/wallet.record.js';
import { moneyFromColumns } from './money-columns.js';

export type WalletRow = InferEntity<typeof WalletRecord>;

export function walletToRow(wallet: Wallet): WalletRow {
  return {
    id: wallet.id,
    playerId: wallet.playerId,
    currency: wallet.currency,
    balance: wallet.balance.amount,
    version: wallet.version,
    createdAt: wallet.createdAt,
    updatedAt: wallet.updatedAt,
  };
}

export function walletFromRow(row: WalletRow): Wallet {
  return Wallet.rehydrate({
    id: row.id,
    playerId: row.playerId,
    currency: row.currency,
    balance: moneyFromColumns(row.balance, row.currency),
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}
