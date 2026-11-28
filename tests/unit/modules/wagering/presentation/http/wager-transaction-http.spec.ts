import { describe, expect, it } from 'bun:test';
import { HttpStatus } from '@nestjs/common';
import { Money } from '../../../../../../src/core/domain/money/money.js';
import { InvalidRequestError } from '../../../../../../src/core/presentation/http/validation/invalid-request.error.js';
import { RejectionCode } from '../../../../../../src/modules/wagering/domain/failure-code.js';
import { WagerTransaction } from '../../../../../../src/modules/wagering/domain/wager-transaction.js';
import { WagerTransactionKind } from '../../../../../../src/modules/wagering/domain/wager-transaction-kind.js';
import { wagerTransactionKindPolicies } from '../../../../../../src/modules/wagering/domain/wager-transaction-kind-policy.js';
import { WagerTransactionStatus } from '../../../../../../src/modules/wagering/domain/wager-transaction-status.js';
import {
  idempotencyKeyOf,
  maximumTextLength,
  openWalletBodySchema,
  providerTransactionParametersSchema,
  submittableKinds,
  submitWagerTransactionBodySchema,
  transactionParametersSchema,
} from '../../../../../../src/modules/wagering/presentation/http/wager-transaction.requests.js';
import {
  httpStatusByTransactionStatus,
  toSubmitWagerTransactionResponse,
  toWagerTransactionResponse,
} from '../../../../../../src/modules/wagering/presentation/http/wager-transaction.responses.js';

function brl(amount: string): Money {
  return Money.from({ amount, currency: 'BRL' });
}

const validBody = {
  providerId: 'provider-a',
  externalTransactionId: 'transaction-123',
  playerId: 'player-1',
  walletId: '0192f291-27dd-7d3f-8071-5f8685deef37',
  roundId: 'round-987',
  gameId: 'fortune-chimp',
  kind: WagerTransactionKind.Bet,
  money: { amount: '25.00', currency: 'BRL' },
};

function idempotencyFailure(value: string | string[] | undefined) {
  try {
    idempotencyKeyOf(value);
  } catch (error) {
    return error as InvalidRequestError;
  }
  throw new Error('Expected the key to be refused');
}

describe('submit wager transaction body', () => {
  it('accepts the body of the challenge', () => {
    expect(submitWagerTransactionBodySchema.parse(validBody)).toEqual(
      validBody,
    );
  });

  it('accepts a reference', () => {
    expect(
      submitWagerTransactionBodySchema.parse({
        ...validBody,
        kind: 'REFUND',
        referenceExternalTransactionId: 'transaction-100',
      }).referenceExternalTransactionId,
    ).toBe('transaction-100');
  });

  it('accepts exactly the kinds a provider can submit', () => {
    const kinds: readonly string[] = submittableKinds;

    expect([...kinds].sort()).toEqual(
      Object.values(WagerTransactionKind)
        .filter((kind) => wagerTransactionKindPolicies[kind].submittable)
        .sort(),
    );
  });

  it.each([
    ['an opening', { kind: 'OPENING' }],
    ['an unknown kind', { kind: 'JACKPOT' }],
    ['a numeric amount', { money: { amount: 25, currency: 'BRL' } }],
    ['a wallet id that is not a uuid', { walletId: 'wallet-1' }],
    ['an empty provider', { providerId: '' }],
    [
      'a provider that is too long',
      { providerId: 'a'.repeat(maximumTextLength + 1) },
    ],
    ['an empty reference', { referenceExternalTransactionId: '' }],
    ['an unknown field', { amount: '25.00' }],
  ])('refuses %s', (_description, change) => {
    expect(
      submitWagerTransactionBodySchema.safeParse({ ...validBody, ...change })
        .success,
    ).toBe(false);
  });

  it.each([
    'providerId',
    'externalTransactionId',
    'playerId',
    'walletId',
    'roundId',
    'gameId',
    'kind',
    'money',
  ])('requires the %s', (field) => {
    const body: Record<string, unknown> = { ...validBody };
    delete body[field];

    expect(submitWagerTransactionBodySchema.safeParse(body).success).toBe(
      false,
    );
  });
});

describe('open wallet body', () => {
  it('accepts the body of the challenge', () => {
    const body = {
      playerId: '0192f28f-5dc0-7d58-bdb2-814ad6a0f4a1',
      initialBalance: { amount: '1000.00', currency: 'BRL' },
    };

    expect(openWalletBodySchema.parse(body)).toEqual(body);
  });

  it.each([
    ['a missing balance', { playerId: 'player-1' }],
    [
      'an empty player',
      { playerId: '', initialBalance: { amount: '1.00', currency: 'BRL' } },
    ],
    [
      'a numeric balance',
      { playerId: 'player-1', initialBalance: { amount: 1, currency: 'BRL' } },
    ],
    [
      'an unknown field',
      {
        playerId: 'player-1',
        initialBalance: { amount: '1.00', currency: 'BRL' },
        currency: 'BRL',
      },
    ],
  ])('refuses %s', (_description, body) => {
    expect(openWalletBodySchema.safeParse(body).success).toBe(false);
  });
});

describe('transaction path parameters', () => {
  it('requires a uuid as the internal id', () => {
    expect(
      transactionParametersSchema.safeParse({
        transactionId: '0192f298-345e-7e38-af88-e43f851a819d',
      }).success,
    ).toBe(true);
    expect(
      transactionParametersSchema.safeParse({ transactionId: 'abc' }).success,
    ).toBe(false);
  });

  it('accepts any provider and external id within the maximum length', () => {
    expect(
      providerTransactionParametersSchema.safeParse({
        providerId: 'provider-a',
        externalTransactionId: 'transaction-123',
      }).success,
    ).toBe(true);
    expect(
      providerTransactionParametersSchema.safeParse({
        providerId: 'provider-a',
        externalTransactionId: 'a'.repeat(maximumTextLength + 1),
      }).success,
    ).toBe(false);
  });
});

describe('idempotencyKeyOf', () => {
  it('returns the key of the header', () => {
    expect(idempotencyKeyOf('provider-a:transaction-123')).toBe(
      'provider-a:transaction-123',
    );
  });

  it('accepts a key with exactly the maximum length', () => {
    const key = 'a'.repeat(maximumTextLength);

    expect(idempotencyKeyOf(key)).toBe(key);
  });

  it.each([
    ['a missing header', undefined],
    ['an empty header', ''],
    ['a blank header', '   '],
    ['a repeated header', ['key-1', 'key-2']],
    ['a key that is too long', 'a'.repeat(maximumTextLength + 1)],
  ])('refuses %s', (_description, value) => {
    const error = idempotencyFailure(value);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect(error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect(error.details).toEqual([
      { field: 'idempotency-key', message: 'Required' },
    ]);
  });
});

describe('wager transaction responses', () => {
  it('answers each status with a different http status', () => {
    expect(httpStatusByTransactionStatus).toEqual({
      PROCESSED: HttpStatus.OK,
      PENDING: HttpStatus.ACCEPTED,
      PENDING_REFERENCE: HttpStatus.ACCEPTED,
      REJECTED: HttpStatus.UNPROCESSABLE_ENTITY,
      FAILED: HttpStatus.INTERNAL_SERVER_ERROR,
    });
  });

  it('describes a processed submission', () => {
    expect(
      toSubmitWagerTransactionResponse({
        transactionId: 'transaction-1',
        status: WagerTransactionStatus.Processed,
        balance: brl('975'),
        failureCode: undefined,
        idempotentReplay: false,
      }),
    ).toEqual({
      transactionId: 'transaction-1',
      status: 'PROCESSED',
      balance: { amount: '975.00', currency: 'BRL' },
      failureCode: null,
      idempotentReplay: false,
    });
  });

  it('describes a waiting submission without a balance', () => {
    expect(
      toSubmitWagerTransactionResponse({
        transactionId: 'transaction-1',
        status: WagerTransactionStatus.PendingReference,
        balance: undefined,
        failureCode: undefined,
        idempotentReplay: true,
      }),
    ).toEqual({
      transactionId: 'transaction-1',
      status: 'PENDING_REFERENCE',
      balance: null,
      failureCode: null,
      idempotentReplay: true,
    });
  });

  it('describes a stored transaction', () => {
    const createdAt = new Date('2026-11-28T10:00:00.000Z');
    const transaction = WagerTransaction.create({
      id: 'transaction-1',
      providerId: 'provider-a',
      externalTransactionId: 'external-1',
      idempotencyKey: 'provider-a:external-1',
      payloadHash: 'payload-hash',
      walletId: 'wallet-1',
      playerId: 'player-1',
      roundId: 'round-1',
      gameId: 'game-1',
      kind: 'REFUND',
      money: brl('25'),
      referenceExternalTransactionId: 'bet-1',
      createdAt,
    });

    expect(toWagerTransactionResponse(transaction)).toEqual({
      id: 'transaction-1',
      providerId: 'provider-a',
      externalTransactionId: 'external-1',
      playerId: 'player-1',
      walletId: 'wallet-1',
      roundId: 'round-1',
      gameId: 'game-1',
      kind: 'REFUND',
      money: { amount: '25.00', currency: 'BRL' },
      referenceExternalTransactionId: 'bet-1',
      referenceTransactionId: null,
      status: 'PENDING',
      failureCode: null,
      balance: null,
      createdAt: '2026-11-28T10:00:00.000Z',
      processedAt: null,
    });

    transaction.reject(RejectionCode.AlreadyReversed, brl('100'));

    expect(toWagerTransactionResponse(transaction)).toMatchObject({
      status: 'REJECTED',
      failureCode: 'ALREADY_REVERSED',
      balance: { amount: '100.00', currency: 'BRL' },
    });
  });

  it('describes a processed transaction with its resolved reference', () => {
    const transaction = WagerTransaction.create({
      id: 'transaction-2',
      providerId: 'provider-a',
      externalTransactionId: 'external-2',
      idempotencyKey: 'provider-a:external-2',
      payloadHash: 'payload-hash',
      walletId: 'wallet-1',
      playerId: 'player-1',
      roundId: 'round-1',
      gameId: 'game-1',
      kind: 'WIN',
      money: brl('10'),
      referenceExternalTransactionId: 'bet-1',
      createdAt: new Date('2026-11-28T10:00:00.000Z'),
    });
    transaction.markProcessed({
      referenceTransactionId: 'transaction-0',
      observedBalance: brl('110'),
      processedAt: new Date('2026-11-28T10:00:01.000Z'),
    });

    expect(toWagerTransactionResponse(transaction)).toMatchObject({
      referenceTransactionId: 'transaction-0',
      status: 'PROCESSED',
      balance: { amount: '110.00', currency: 'BRL' },
      processedAt: '2026-11-28T10:00:01.000Z',
    });
  });
});
