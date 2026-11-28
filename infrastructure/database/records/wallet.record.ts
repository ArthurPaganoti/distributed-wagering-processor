import { defineEntity, p } from '@mikro-orm/postgresql';
import { currencyColumn, moneyAmountColumn } from './columns.js';

export const WalletRecord = defineEntity({
  name: 'WalletRecord',
  tableName: 'wallets',
  properties: {
    id: p.uuid().primary(),
    playerId: p.text(),
    currency: currencyColumn(),
    balance: moneyAmountColumn(),
    version: p.integer(),
    createdAt: p.datetime(),
    updatedAt: p.datetime(),
  },
});
