import type { InferEntity } from '@mikro-orm/postgresql';
import { Money } from '../../../src/core/domain/money/money.js';
import type { FailureCode } from '../../../src/modules/wagering/domain/failure-code.js';
import { WagerTransaction } from '../../../src/modules/wagering/domain/wager-transaction.js';
import type { WagerTransactionKind } from '../../../src/modules/wagering/domain/wager-transaction-kind.js';
import type { WagerTransactionStatus } from '../../../src/modules/wagering/domain/wager-transaction-status.js';
import type { WagerTransactionRecord } from '../records/wager-transaction.record.js';

export type WagerTransactionRow = InferEntity<typeof WagerTransactionRecord>;

export type WagerTransactionOutcomeRow = Pick<
  WagerTransactionRow,
  | 'status'
  | 'referenceTransactionId'
  | 'failureCode'
  | 'observedBalance'
  | 'processedAt'
>;

export function wagerTransactionOutcomeToRow(
  transaction: WagerTransaction,
): WagerTransactionOutcomeRow {
  return {
    status: transaction.status,
    referenceTransactionId: transaction.referenceTransactionId ?? null,
    failureCode: transaction.failureCode ?? null,
    observedBalance: transaction.observedBalance?.toJSON().amount ?? null,
    processedAt: transaction.processedAt ?? null,
  };
}

export function wagerTransactionToRow(
  transaction: WagerTransaction,
): WagerTransactionRow {
  return {
    id: transaction.id,
    providerId: transaction.providerId,
    externalTransactionId: transaction.externalTransactionId,
    idempotencyKey: transaction.idempotencyKey,
    payloadHash: transaction.payloadHash,
    walletId: transaction.walletId,
    playerId: transaction.playerId,
    roundId: transaction.roundId,
    gameId: transaction.gameId,
    kind: transaction.kind,
    amount: transaction.money.toJSON().amount,
    currency: transaction.money.currency,
    referenceExternalTransactionId:
      transaction.referenceExternalTransactionId ?? null,
    createdAt: transaction.createdAt,
    ...wagerTransactionOutcomeToRow(transaction),
  };
}

export function wagerTransactionFromRow(
  row: WagerTransactionRow,
): WagerTransaction {
  return WagerTransaction.rehydrate({
    id: row.id,
    providerId: row.providerId,
    externalTransactionId: row.externalTransactionId,
    idempotencyKey: row.idempotencyKey,
    payloadHash: row.payloadHash,
    walletId: row.walletId,
    playerId: row.playerId,
    roundId: row.roundId,
    gameId: row.gameId,
    kind: row.kind as WagerTransactionKind,
    money: Money.from({ amount: row.amount, currency: row.currency }),
    referenceExternalTransactionId:
      row.referenceExternalTransactionId ?? undefined,
    createdAt: row.createdAt,
    status: row.status as WagerTransactionStatus,
    referenceTransactionId: row.referenceTransactionId ?? undefined,
    failureCode: (row.failureCode ?? undefined) as FailureCode | undefined,
    observedBalance:
      row.observedBalance === null || row.observedBalance === undefined
        ? undefined
        : Money.from({ amount: row.observedBalance, currency: row.currency }),
    processedAt: row.processedAt ?? undefined,
  });
}
