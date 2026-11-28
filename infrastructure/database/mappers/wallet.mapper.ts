import type { InferEntity } from '@mikro-orm/postgresql';
import { Money } from '../../../src/core/domain/money/money.js';
import { Wallet } from '../../../src/modules/wallet/domain/wallet.js';
import type { WalletRecord } from '../records/wallet.record.js';

export type WalletRow = InferEntity<typeof WalletRecord>;

export function walletToRow(wallet: Wallet): WalletRow {
  return {
    id: wallet.id,
    playerId: wallet.playerId,
    currency: wallet.currency,
    balance: wallet.balance.toJSON().amount,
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
    balance: Money.from({ amount: row.balance, currency: row.currency }),
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}
