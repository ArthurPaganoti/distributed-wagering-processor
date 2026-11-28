import { defineEntity, p } from '@mikro-orm/postgresql';
import { currencyColumn, moneyAmountColumn } from './columns.js';

export const WalletLedgerEntryRecord = defineEntity({
  name: 'WalletLedgerEntryRecord',
  tableName: 'wallet_ledger_entries',
  properties: {
    id: p.uuid().primary(),
    walletId: p.uuid(),
    transactionId: p.uuid(),
    direction: p.text(),
    amount: moneyAmountColumn(),
    currency: currencyColumn(),
    balanceBefore: moneyAmountColumn(),
    balanceAfter: moneyAmountColumn(),
    walletVersion: p.integer(),
    createdAt: p.datetime(),
  },
});
