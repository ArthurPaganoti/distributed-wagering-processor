import { HttpStatus } from '@nestjs/common';
import {
  toMoneyResponse,
  toOptionalMoneyResponse,
} from '../../../../../../shared/adapters/inbound/http/money/money.response.js';
import type { SubmitWagerTransactionResult } from '../../../../application/use-cases/submit-wager-transaction/submit-wager-transaction.use-case.js';
import type { WagerTransaction } from '../../../../domain/entities/wager-transaction.js';
import { WagerTransactionStatus } from '../../../../domain/value-objects/wager-transaction-status.js';
import type {
  SubmitWagerTransactionResponse,
  WagerTransactionResponse,
} from '../dto/wager-transaction.responses.js';

export const httpStatusByTransactionStatus: Readonly<
  Record<WagerTransactionStatus, HttpStatus>
> = {
  [WagerTransactionStatus.Processed]: HttpStatus.OK,
  [WagerTransactionStatus.Pending]: HttpStatus.ACCEPTED,
  [WagerTransactionStatus.PendingReference]: HttpStatus.ACCEPTED,
  [WagerTransactionStatus.Rejected]: HttpStatus.UNPROCESSABLE_ENTITY,
  [WagerTransactionStatus.Failed]: HttpStatus.INTERNAL_SERVER_ERROR,
};

export function toSubmitWagerTransactionResponse(
  result: SubmitWagerTransactionResult,
): SubmitWagerTransactionResponse {
  return {
    transactionId: result.transactionId,
    status: result.status,
    balance: toOptionalMoneyResponse(result.balance),
    failureCode: result.failureCode ?? null,
    idempotentReplay: result.idempotentReplay,
  };
}

export function toWagerTransactionResponse(
  transaction: WagerTransaction,
): WagerTransactionResponse {
  const { observedBalance, processedAt } = transaction;

  return {
    id: transaction.id,
    providerId: transaction.providerId,
    externalTransactionId: transaction.externalTransactionId,
    playerId: transaction.playerId,
    walletId: transaction.walletId,
    roundId: transaction.roundId,
    gameId: transaction.gameId,
    kind: transaction.kind,
    money: toMoneyResponse(transaction.money),
    referenceExternalTransactionId:
      transaction.referenceExternalTransactionId ?? null,
    referenceTransactionId: transaction.referenceTransactionId ?? null,
    status: transaction.status,
    failureCode: transaction.failureCode ?? null,
    balance: toOptionalMoneyResponse(observedBalance),
    createdAt: transaction.createdAt.toISOString(),
    processedAt: processedAt?.toISOString() ?? null,
  };
}
