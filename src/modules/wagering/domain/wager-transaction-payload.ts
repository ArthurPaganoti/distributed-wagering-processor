import type { Money } from '../../../core/domain/money/money.js';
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

type CanonicalValue =
  string | null | { readonly [key: string]: CanonicalValue };

function sortKeys(value: CanonicalValue): CanonicalValue {
  if (value === null || typeof value === 'string') {
    return value;
  }
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sortKeys(value[key] ?? null)]),
  );
}

export function canonicalizeWagerTransactionPayload(
  payload: WagerTransactionPayload,
): string {
  const money = payload.money.toJSON();
  return JSON.stringify(
    sortKeys({
      providerId: payload.providerId,
      externalTransactionId: payload.externalTransactionId,
      playerId: payload.playerId,
      walletId: payload.walletId,
      roundId: payload.roundId,
      gameId: payload.gameId,
      kind: payload.kind,
      money: { amount: money.amount, currency: money.currency },
      referenceExternalTransactionId:
        payload.referenceExternalTransactionId ?? null,
    }),
  );
}
