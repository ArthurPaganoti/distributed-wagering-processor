import { beforeEach, describe, expect, it } from 'bun:test';
import { WalletNotFoundError } from '../../../../../../../src/modules/wallet/application/errors/wallet-not-found.error.js';
import { ReconciliationRecorderPort } from '../../../../../../../src/modules/wallet/application/ports/reconciliation-recorder.port.js';
import { ReconcileWalletUseCase } from '../../../../../../../src/modules/wallet/application/use-cases/reconcile-wallet/reconcile-wallet.use-case.js';
import { Wallet } from '../../../../../../../src/modules/wallet/domain/entities/wallet.js';
import type { WalletReconciliation } from '../../../../../../../src/modules/wallet/domain/value-objects/wallet-reconciliation.js';
import { Money } from '../../../../../../../src/shared/domain/money/money.js';
import {
  InMemoryWageringStore,
  InMemoryWalletReader,
} from '../../../../../../support/in-memory-wagering.js';
import { rejectionOf } from '../../../../../../support/rejection.js';

function brl(amount: string): Money {
  return Money.from({ amount, currency: 'BRL' });
}

const now = new Date('2026-11-28T10:00:00.000Z');

class RecordingRecorder extends ReconciliationRecorderPort {
  recorded: WalletReconciliation[] = [];

  record(reconciliation: WalletReconciliation): void {
    this.recorded.push(reconciliation);
  }
}

let store: InMemoryWageringStore;
let recorder: RecordingRecorder;

function seedWallet(): Wallet {
  const { wallet, openingEntry } = Wallet.open({
    id: 'wallet-1',
    playerId: 'player-1',
    initialBalance: brl('100.00'),
    openedAt: now,
    openingMovement: { ledgerEntryId: 'entry-1', transactionId: 'opening-1' },
  });

  if (openingEntry !== undefined) {
    store.contents.ledgerEntries.push(openingEntry);
  }

  store.contents.ledgerEntries.push(
    wallet.debit(brl('25.00'), {
      ledgerEntryId: 'entry-2',
      transactionId: 'bet-1',
      occurredAt: now,
    }),
  );
  store.saveWallet(wallet);

  return wallet;
}

function useCase(): ReconcileWalletUseCase {
  return new ReconcileWalletUseCase(new InMemoryWalletReader(store), recorder);
}

beforeEach(() => {
  store = new InMemoryWageringStore();
  recorder = new RecordingRecorder();
});

describe('ReconcileWalletUseCase', () => {
  it('compares the stored balance with the ledger and records the result', async () => {
    seedWallet();

    const result = await useCase().execute('wallet-1');

    expect(result.walletId).toBe('wallet-1');
    expect(result.storedBalance.equals(brl('75.00'))).toBe(true);
    expect(result.calculatedBalance.equals(brl('75.00'))).toBe(true);
    expect(result.checkedEntries).toBe(2);
    expect(result.isConsistent()).toBe(true);
    expect(recorder.recorded).toEqual([result]);
  });

  it('reports a divergence without fixing anything', async () => {
    const wallet = seedWallet();

    store.saveWallet(
      Wallet.rehydrate({
        id: wallet.id,
        playerId: wallet.playerId,
        currency: wallet.currency,
        balance: brl('80.00'),
        version: wallet.version,
        createdAt: wallet.createdAt,
        updatedAt: wallet.updatedAt,
      }),
    );

    const result = await useCase().execute('wallet-1');

    expect(result.isConsistent()).toBe(false);
    expect(result.difference.toString()).toBe('5.00 BRL');
    expect(recorder.recorded).toEqual([result]);
    expect(store.wallet('wallet-1')?.balance.equals(brl('80.00'))).toBe(true);
    expect(store.ledgerEntries).toHaveLength(2);
  });

  it('refuses a wallet that does not exist and records nothing', async () => {
    const error = await rejectionOf(useCase().execute('missing'));

    expect(error).toBeInstanceOf(WalletNotFoundError);
    expect(recorder.recorded).toEqual([]);
  });
});
