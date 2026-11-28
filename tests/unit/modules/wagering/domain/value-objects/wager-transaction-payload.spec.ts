import { describe, expect, it } from 'bun:test';
import {
  canonicalizeWagerTransactionPayload,
  type WagerTransactionPayload,
} from '../../../../../../src/modules/wagering/domain/value-objects/wager-transaction-payload.js';
import { Money } from '../../../../../../src/shared/domain/money/money.js';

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

describe('canonicalizeWagerTransactionPayload', () => {
  it('writes the business fields as json with the keys in alphabetical order', () => {
    expect(canonicalizeWagerTransactionPayload(payload)).toBe(
      '{"externalTransactionId":"transaction-123","gameId":"fortune-chimp","kind":"BET","money":{"amount":"25.00","currency":"BRL"},"playerId":"player-1","providerId":"provider-a","referenceExternalTransactionId":null,"roundId":"round-987","walletId":"wallet-1"}',
    );
  });

  it('writes a missing reference as null so the shape never changes', () => {
    const canonical = JSON.parse(
      canonicalizeWagerTransactionPayload(payload),
    ) as Record<string, unknown>;

    expect(canonical.referenceExternalTransactionId).toBeNull();
  });

  it('writes the reference when there is one', () => {
    const canonical = JSON.parse(
      canonicalizeWagerTransactionPayload({
        ...payload,
        kind: 'REFUND',
        referenceExternalTransactionId: 'transaction-100',
      }),
    ) as Record<string, unknown>;

    expect(canonical.referenceExternalTransactionId).toBe('transaction-100');
  });

  it('gives the same text for amounts written in different ways', () => {
    expect(
      canonicalizeWagerTransactionPayload({
        ...payload,
        money: Money.from({ amount: '25', currency: 'BRL' }),
      }),
    ).toBe(canonicalizeWagerTransactionPayload(payload));
  });

  it('gives the same text regardless of the order of the received fields', () => {
    const reordered: WagerTransactionPayload = {
      referenceExternalTransactionId: undefined,
      money: payload.money,
      kind: payload.kind,
      gameId: payload.gameId,
      roundId: payload.roundId,
      walletId: payload.walletId,
      playerId: payload.playerId,
      externalTransactionId: payload.externalTransactionId,
      providerId: payload.providerId,
    };

    expect(canonicalizeWagerTransactionPayload(reordered)).toBe(
      canonicalizeWagerTransactionPayload(payload),
    );
  });

  it('ignores fields outside the business subset', () => {
    const withTransportFields = {
      ...payload,
      idempotencyKey: 'provider-a:transaction-123',
      messageId: 'message-1',
    };

    expect(canonicalizeWagerTransactionPayload(withTransportFields)).toBe(
      canonicalizeWagerTransactionPayload(payload),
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
    [
      'referenceExternalTransactionId',
      { referenceExternalTransactionId: 'transaction-100' },
    ],
  ])('changes when %s changes', (_field, overrides) => {
    expect(
      canonicalizeWagerTransactionPayload({ ...payload, ...overrides }),
    ).not.toBe(canonicalizeWagerTransactionPayload(payload));
  });
});
