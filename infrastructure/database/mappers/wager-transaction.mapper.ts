import type { InferEntity } from '@mikro-orm/postgresql';
import { WagerTransaction } from '../../../src/modules/wagering/domain/entities/wager-transaction.js';
import type { FailureCode } from '../../../src/modules/wagering/domain/value-objects/failure-code.js';
import type { WagerTransactionKind } from '../../../src/modules/wagering/domain/value-objects/wager-transaction-kind.js';
import type { WagerTransactionStatus } from '../../../src/modules/wagering/domain/value-objects/wager-transaction-status.js';
import type { WagerTransactionRecord } from '../records/wager-transaction.record.js';
import { moneyFromColumns, optionalMoneyFromColumns } from './money-columns.js';

export type WagerTransactionRow = InferEntity<typeof WagerTransactionRecord>;

export type WagerTransactionOutcomeRow = Pick<
  WagerTransactionRow,
  | 'status'
  | 'referenceTransactionId'
  | 'failureCode'
  | 'observedBalance'
  | 'processedAt'
  | 'referenceAttempts'
  | 'nextReferenceAttemptAt'
>;

export function wagerTransactionOutcomeToRow(
  transaction: WagerTransaction,
): WagerTransactionOutcomeRow {
  return {
    status: transaction.status,
    referenceTransactionId: transaction.referenceTransactionId ?? null,
    failureCode: transaction.failureCode ?? null,
    observedBalance: transaction.observedBalance?.amount ?? null,
    processedAt: transaction.processedAt ?? null,
    referenceAttempts: transaction.referenceAttempts,
    nextReferenceAttemptAt: transaction.nextReferenceAttemptAt ?? null,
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
    amount: transaction.money.amount,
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
    money: moneyFromColumns(row.amount, row.currency),
    referenceExternalTransactionId:
      row.referenceExternalTransactionId ?? undefined,
    createdAt: row.createdAt,
    status: row.status as WagerTransactionStatus,
    referenceTransactionId: row.referenceTransactionId ?? undefined,
    failureCode: (row.failureCode ?? undefined) as FailureCode | undefined,
    observedBalance: optionalMoneyFromColumns(
      row.observedBalance,
      row.currency,
    ),
    processedAt: row.processedAt ?? undefined,
    referenceAttempts: row.referenceAttempts,
    nextReferenceAttemptAt: row.nextReferenceAttemptAt ?? undefined,
  });
}
