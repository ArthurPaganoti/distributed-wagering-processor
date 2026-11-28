import { beforeEach, describe, expect, it } from 'bun:test';
import { WagerTransactionNotFoundError } from '../../../../../../src/modules/wagering/application/errors/wager-transaction-not-found.error.js';
import { FindProviderWagerTransactionUseCase } from '../../../../../../src/modules/wagering/application/use-cases/find-provider-wager-transaction/find-provider-wager-transaction.use-case.js';
import { GetWagerTransactionUseCase } from '../../../../../../src/modules/wagering/application/use-cases/get-wager-transaction/get-wager-transaction.use-case.js';
import { WagerTransaction } from '../../../../../../src/modules/wagering/domain/entities/wager-transaction.js';
import { ProviderMismatchError } from '../../../../../../src/shared/application/errors/provider-mismatch.error.js';
import { Money } from '../../../../../../src/shared/domain/money/money.js';
import {
  InMemoryWagerTransactionReader,
  InMemoryWageringStore,
} from '../../../../../support/in-memory-wagering.js';
import { rejectionOf } from '../../../../../support/rejection.js';

let store: InMemoryWageringStore;
let reader: InMemoryWagerTransactionReader;

beforeEach(() => {
  store = new InMemoryWageringStore();
  reader = new InMemoryWagerTransactionReader(store);
  store.saveTransaction(
    WagerTransaction.create({
      id: 'transaction-1',
      providerId: 'provider-a',
      externalTransactionId: 'external-1',
      idempotencyKey: 'provider-a:external-1',
      payloadHash: 'payload-hash',
      walletId: 'wallet-1',
      playerId: 'player-1',
      roundId: 'round-1',
      gameId: 'game-1',
      kind: 'BET',
      money: Money.from({ amount: '25.00', currency: 'BRL' }),
      referenceExternalTransactionId: undefined,
      createdAt: new Date('2026-11-28T10:00:00.000Z'),
    }),
  );
});

describe('GetWagerTransactionUseCase', () => {
  const find = (transactionId: string, authenticatedProviderId?: string) =>
    new GetWagerTransactionUseCase(reader).execute({
      transactionId,
      authenticatedProviderId,
    });

  it('returns the transaction', async () => {
    expect((await find('transaction-1')).externalTransactionId).toBe(
      'external-1',
    );
  });

  it('returns the transaction to the provider that sent it', async () => {
    expect((await find('transaction-1', 'provider-a')).id).toBe(
      'transaction-1',
    );
  });

  it('hides a transaction of another provider as if it did not exist', async () => {
    const error = await rejectionOf(find('transaction-1', 'provider-b'));

    expect(error).toBeInstanceOf(WagerTransactionNotFoundError);
  });

  it('refuses a transaction that does not exist', async () => {
    const error = await rejectionOf(find('missing'));

    expect(error).toBeInstanceOf(WagerTransactionNotFoundError);
    expect(
      (error as WagerTransactionNotFoundError).transactionDescription,
    ).toBe('missing');
  });
});

describe('FindProviderWagerTransactionUseCase', () => {
  const find = (
    providerId: string,
    externalTransactionId: string,
    authenticatedProviderId?: string,
  ) =>
    new FindProviderWagerTransactionUseCase(reader).execute({
      providerId,
      externalTransactionId,
      authenticatedProviderId,
    });

  it('returns the transaction of the provider', async () => {
    expect((await find('provider-a', 'external-1')).id).toBe('transaction-1');
  });

  it('accepts the provider that is authenticated', async () => {
    expect((await find('provider-a', 'external-1', 'provider-a')).id).toBe(
      'transaction-1',
    );
  });

  it('refuses to look into another provider', async () => {
    const error = await rejectionOf(
      find('provider-a', 'external-1', 'provider-b'),
    );

    expect(error).toBeInstanceOf(ProviderMismatchError);
  });

  it('refuses an external id the provider never sent', async () => {
    const error = await rejectionOf(find('provider-b', 'external-1'));

    expect(error).toBeInstanceOf(WagerTransactionNotFoundError);
    expect(
      (error as WagerTransactionNotFoundError).transactionDescription,
    ).toBe('external-1 of provider provider-b');
  });
});
