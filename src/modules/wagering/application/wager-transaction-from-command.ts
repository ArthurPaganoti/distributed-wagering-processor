import { WagerTransaction } from '../domain/entities/wager-transaction.js';
import { hashWagerTransactionPayload } from './hash-wager-transaction-payload.js';
import type { SubmitWagerTransactionCommand } from './use-cases/submit-wager-transaction/submit-wager-transaction.use-case.js';

export function wagerTransactionFromCommand(
  command: SubmitWagerTransactionCommand,
  id: string,
  createdAt: Date,
): WagerTransaction {
  return WagerTransaction.create({
    id,
    providerId: command.providerId,
    externalTransactionId: command.externalTransactionId,
    idempotencyKey: command.idempotencyKey,
    payloadHash: hashWagerTransactionPayload(command),
    walletId: command.walletId,
    playerId: command.playerId,
    roundId: command.roundId,
    gameId: command.gameId,
    kind: command.kind,
    money: command.money,
    referenceExternalTransactionId: command.referenceExternalTransactionId,
    createdAt,
  });
}
