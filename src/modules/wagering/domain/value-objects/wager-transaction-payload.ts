import type { Money } from '../../../../shared/domain/money/money.js';
import { canonicalJsonOf } from '../../../../shared/domain/serialization/canonical-json.js';
import type { WagerTransactionKind } from './wager-transaction-kind.js';

export interface WagerTransactionPayload {
  readonly providerId: string;
  readonly externalTransactionId: string;
  readonly playerId: string;
  readonly walletId: string;
  readonly roundId: string;
  readonly gameId: string;
  readonly kind: WagerTransactionKind;
  readonly money: Money;
  readonly referenceExternalTransactionId: string | undefined;
}

export function canonicalizeWagerTransactionPayload(
  payload: WagerTransactionPayload,
): string {
  return canonicalJsonOf({
    providerId: payload.providerId,
    externalTransactionId: payload.externalTransactionId,
    playerId: payload.playerId,
    walletId: payload.walletId,
    roundId: payload.roundId,
    gameId: payload.gameId,
    kind: payload.kind,
    money: payload.money.toJSON(),
    referenceExternalTransactionId:
      payload.referenceExternalTransactionId ?? null,
  });
}
