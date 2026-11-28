import { beforeEach, describe, expect, it } from 'bun:test';
import { WalletNotFoundError } from '../../../../../../src/modules/wallet/application/errors/wallet-not-found.error.js';
import { GetWalletUseCase } from '../../../../../../src/modules/wallet/application/use-cases/get-wallet/get-wallet.use-case.js';
import { ListWalletLedgerUseCase } from '../../../../../../src/modules/wallet/application/use-cases/list-wallet-ledger/list-wallet-ledger.use-case.js';
import { Wallet } from '../../../../../../src/modules/wallet/domain/entities/wallet.js';
import { Money } from '../../../../../../src/shared/domain/money/money.js';
import {
  InMemoryWageringStore,
  InMemoryWalletReader,
} from '../../../../../support/in-memory-wagering.js';
import { rejectionOf } from '../../../../../support/rejection.js';

function brl(amount: string): Money {
  return Money.from({ amount, currency: 'BRL' });
}

const now = new Date('2026-11-28T10:00:00.000Z');

let store: InMemoryWageringStore;

function seedWalletWithMovements(movements: number): void {
  const { wallet, openingEntry } = Wallet.open({
    id: 'wallet-1',
    playerId: 'player-1',
    initialBalance: brl('100.00'),
    openedAt: now,
    openingMovement: {
      ledgerEntryId: 'entry-1',
      transactionId: 'transaction-1',
    },
  });

  if (openingEntry !== undefined) {
    store.contents.ledgerEntries.push(openingEntry);
  }

  for (let index = 2; index <= movements; index += 1) {
    store.contents.ledgerEntries.push(
      wallet.debit(brl('1.00'), {
        ledgerEntryId: `entry-${String(index)}`,
        transactionId: `transaction-${String(index)}`,
        occurredAt: now,
      }),
    );
  }

  store.saveWallet(wallet);
}

beforeEach(() => {
  store = new InMemoryWageringStore();
});

describe('GetWalletUseCase', () => {
  it('returns the wallet', async () => {
    seedWalletWithMovements(3);

    const wallet = await new GetWalletUseCase(
      new InMemoryWalletReader(store),
    ).execute('wallet-1');

    expect(wallet.balance.equals(brl('98.00'))).toBe(true);
    expect(wallet.version).toBe(3);
  });

  it('refuses a wallet that does not exist', async () => {
    const error = await rejectionOf(
      new GetWalletUseCase(new InMemoryWalletReader(store)).execute('missing'),
    );

    expect(error).toBeInstanceOf(WalletNotFoundError);
  });
});

describe('ListWalletLedgerUseCase', () => {
  const list = (afterWalletVersion: number | undefined, limit: number) =>
    new ListWalletLedgerUseCase(new InMemoryWalletReader(store)).execute({
      walletId: 'wallet-1',
      afterWalletVersion,
      limit,
    });

  it('returns the first page and where the next one starts', async () => {
    seedWalletWithMovements(5);

    const page = await list(undefined, 2);

    expect(page.entries.map((entry) => entry.walletVersion)).toEqual([1, 2]);
    expect(page.nextAfterWalletVersion).toBe(2);
  });

  it('continues after the given version', async () => {
    seedWalletWithMovements(5);

    const page = await list(2, 2);

    expect(page.entries.map((entry) => entry.walletVersion)).toEqual([3, 4]);
    expect(page.nextAfterWalletVersion).toBe(4);
  });

  it('has no next page on the last one', async () => {
    seedWalletWithMovements(5);

    const page = await list(4, 2);

    expect(page.entries.map((entry) => entry.walletVersion)).toEqual([5]);
    expect(page.nextAfterWalletVersion).toBeUndefined();
  });

  it('has no next page when the last page is exactly full', async () => {
    seedWalletWithMovements(4);

    const page = await list(2, 2);

    expect(page.entries).toHaveLength(2);
    expect(page.nextAfterWalletVersion).toBeUndefined();
  });

  it('returns an empty page for a wallet without movements', async () => {
    store.saveWallet(
      Wallet.open({
        id: 'wallet-1',
        playerId: 'player-1',
        initialBalance: brl('0.00'),
        openedAt: now,
      }).wallet,
    );

    const page = await list(undefined, 50);

    expect(page.entries).toEqual([]);
    expect(page.nextAfterWalletVersion).toBeUndefined();
  });

  it('refuses a wallet that does not exist', async () => {
    expect(await rejectionOf(list(undefined, 50))).toBeInstanceOf(
      WalletNotFoundError,
    );
  });
});
