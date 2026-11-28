import {
  type EntityManager,
  LockMode,
  UniqueConstraintViolationException,
} from '@mikro-orm/postgresql';
import { ConcurrentWalletUpdateError } from '../../../src/modules/wallet/application/errors/concurrent-wallet-update.error.js';
import { WalletAlreadyExistsError } from '../../../src/modules/wallet/application/errors/wallet-already-exists.error.js';
import { WalletRepositoryPort } from '../../../src/modules/wallet/application/ports/wallet-repository.port.js';
import type { Wallet } from '../../../src/modules/wallet/domain/wallet.js';
import type { WalletLedgerEntry } from '../../../src/modules/wallet/domain/wallet-ledger-entry.js';
import { walletFromRow, walletToRow } from '../mappers/wallet.mapper.js';
import { walletLedgerEntryToRow } from '../mappers/wallet-ledger-entry.mapper.js';
import { WalletRecord } from '../records/wallet.record.js';
import { WalletLedgerEntryRecord } from '../records/wallet-ledger-entry.record.js';

const playerCurrencyConstraint = 'wallets_player_currency_unique';

export class MikroOrmWalletRepository extends WalletRepositoryPort {
  constructor(private readonly entityManager: EntityManager) {
    super();
  }

  async findForUpdate(walletId: string): Promise<Wallet | undefined> {
    const row = await this.entityManager.findOne(
      WalletRecord,
      { id: walletId },
      { lockMode: LockMode.PESSIMISTIC_WRITE, disableIdentityMap: true },
    );
    return row === null ? undefined : walletFromRow(row);
  }

  async add(wallet: Wallet): Promise<void> {
    try {
      await this.entityManager.insert(WalletRecord, walletToRow(wallet));
    } catch (error) {
      if (
        error instanceof UniqueConstraintViolationException &&
        (error as { constraint?: string }).constraint ===
          playerCurrencyConstraint
      ) {
        throw new WalletAlreadyExistsError(wallet.playerId, wallet.currency);
      }
      throw error;
    }
  }

  async appendLedgerEntry(entry: WalletLedgerEntry): Promise<void> {
    await this.entityManager.insert(
      WalletLedgerEntryRecord,
      walletLedgerEntryToRow(entry),
    );
  }

  async recordMovement(
    wallet: Wallet,
    entry: WalletLedgerEntry,
  ): Promise<void> {
    const expectedVersion = entry.walletVersion - 1;
    const { balance, version, updatedAt } = walletToRow(wallet);
    const updatedRows = await this.entityManager.nativeUpdate(
      WalletRecord,
      { id: wallet.id, version: expectedVersion },
      { balance, version, updatedAt },
    );
    if (updatedRows !== 1) {
      throw new ConcurrentWalletUpdateError(wallet.id, expectedVersion);
    }
    await this.appendLedgerEntry(entry);
  }
}
