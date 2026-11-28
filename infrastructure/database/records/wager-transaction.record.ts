import { defineEntity, p } from '@mikro-orm/postgresql';

export const WagerTransactionRecord = defineEntity({
  name: 'WagerTransactionRecord',
  tableName: 'wager_transactions',
  properties: {
    id: p.uuid().primary(),
    providerId: p.text(),
    externalTransactionId: p.text(),
    idempotencyKey: p.text(),
    payloadHash: p.character().length(64),
    walletId: p.uuid(),
    playerId: p.text(),
    roundId: p.text(),
    gameId: p.text(),
    kind: p.text(),
    amount: p.decimal('string').precision(20).scale(2),
    currency: p.character().length(3),
    referenceExternalTransactionId: p.text().nullable(),
    referenceTransactionId: p.uuid().nullable(),
    status: p.text(),
    failureCode: p.text().nullable(),
    observedBalance: p.decimal('string').precision(20).scale(2).nullable(),
    processedAt: p.datetime().nullable(),
    createdAt: p.datetime(),
  },
});
