import { createHash } from 'node:crypto';
import { describe, expect, it } from 'bun:test';
import { hashWagerTransactionPayload } from '../../../../../src/modules/wagering/application/hash-wager-transaction-payload.js';
import {
  canonicalizeWagerTransactionPayload,
  type WagerTransactionPayload,
} from '../../../../../src/modules/wagering/domain/value-objects/wager-transaction-payload.js';
import { Money } from '../../../../../src/shared/domain/money/money.js';

const payload: WagerTransactionPayload = {
  providerId: 'provider-a',
  externalTransactionId: 'transaction-123',
  playerId: 'player-1',
  walletId: 'wallet-1',
  roundId: 'round-987',
  gameId: 'fortune-chimp',
  kind: 'BET',
  money: Money.from({ amount: '25.00', currency: 'BRL' }),
  referenceExternalTransactionId: undefined,
};

describe('hashWagerTransactionPayload', () => {
  it('is the sha-256 of the canonical payload in lowercase hexadecimal', () => {
    expect(hashWagerTransactionPayload(payload)).toBe(
      createHash('sha256')
        .update(canonicalizeWagerTransactionPayload(payload))
        .digest('hex'),
    );
    expect(hashWagerTransactionPayload(payload)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('gives the same hash for two ways of writing the same amount', () => {
    expect(
      hashWagerTransactionPayload({
        ...payload,
        money: Money.from({ amount: '25', currency: 'BRL' }),
      }),
    ).toBe(hashWagerTransactionPayload(payload));
  });

  it('ignores fields that are not part of the business payload', () => {
    const withTransportFields = {
      ...payload,
      idempotencyKey: 'provider-a:transaction-123',
      correlationId: 'correlation-1',
    };

    expect(hashWagerTransactionPayload(withTransportFields)).toBe(
      hashWagerTransactionPayload(payload),
    );
  });

  it.each([
    ['providerId', { providerId: 'provider-b' }],
    ['externalTransactionId', { externalTransactionId: 'transaction-124' }],
    ['playerId', { playerId: 'player-2' }],
    ['walletId', { walletId: 'wallet-2' }],
    ['roundId', { roundId: 'round-988' }],
    ['gameId', { gameId: 'another-game' }],
    ['kind', { kind: 'WIN' as const }],
    ['amount', { money: Money.from({ amount: '25.01', currency: 'BRL' }) }],
    ['currency', { money: Money.from({ amount: '25.00', currency: 'USD' }) }],
    ['reference', { referenceExternalTransactionId: 'transaction-100' }],
  ])('changes when the %s changes', (_field, change) => {
    expect(hashWagerTransactionPayload({ ...payload, ...change })).not.toBe(
      hashWagerTransactionPayload(payload),
    );
  });
});
