import { defineEntity, p } from '@mikro-orm/postgresql';
import { currencyColumn, moneyAmountColumn, sha256Column } from './columns.js';

export const WagerTransactionRecord = defineEntity({
  name: 'WagerTransactionRecord',
  tableName: 'wager_transactions',
  properties: {
    id: p.uuid().primary(),
    providerId: p.text(),
    externalTransactionId: p.text(),
    idempotencyKey: p.text(),
    payloadHash: sha256Column(),
    walletId: p.uuid(),
    playerId: p.text(),
    roundId: p.text(),
    gameId: p.text(),
    kind: p.text(),
    amount: moneyAmountColumn(),
    currency: currencyColumn(),
    referenceExternalTransactionId: p.text().nullable(),
    referenceTransactionId: p.uuid().nullable(),
    status: p.text(),
    failureCode: p.text().nullable(),
    observedBalance: moneyAmountColumn().nullable(),
    processedAt: p.datetime().nullable(),
    referenceAttempts: p.integer(),
    nextReferenceAttemptAt: p.datetime().nullable(),
    createdAt: p.datetime(),
  },
});
