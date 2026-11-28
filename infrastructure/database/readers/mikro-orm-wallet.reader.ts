import type { MikroORM } from '@mikro-orm/postgresql';
import { WalletReaderPort } from '../../../src/modules/wallet/application/ports/wallet-reader.port.js';
import type { WalletLedgerEntry } from '../../../src/modules/wallet/domain/wallet-ledger-entry.js';
import type { Wallet } from '../../../src/modules/wallet/domain/wallet.js';
import { walletLedgerEntryFromRow } from '../mappers/wallet-ledger-entry.mapper.js';
import { walletFromRow } from '../mappers/wallet.mapper.js';
import { readOnlyQuery, readOptions } from '../read-only-query.js';
import { WalletLedgerEntryRecord } from '../records/wallet-ledger-entry.record.js';
import { WalletRecord } from '../records/wallet.record.js';

export class MikroOrmWalletReader extends WalletReaderPort {
  constructor(private readonly objectRelationalMapper: MikroORM) {
    super();
  }

  async findById(walletId: string): Promise<Wallet | undefined> {
    const row = await readOnlyQuery(
      this.objectRelationalMapper,
      (entityManager) =>
        entityManager.findOne(WalletRecord, { id: walletId }, readOptions),
    );

    return row === null ? undefined : walletFromRow(row);
  }

  async listLedgerEntries(
    walletId: string,
    afterWalletVersion: number,
    limit: number,
  ): Promise<WalletLedgerEntry[]> {
    const rows = await readOnlyQuery(
      this.objectRelationalMapper,
      (entityManager) =>
        entityManager.find(
          WalletLedgerEntryRecord,
          { walletId, walletVersion: { $gt: afterWalletVersion } },
          { ...readOptions, orderBy: { walletVersion: 'asc' }, limit },
        ),
    );

    return rows.map((row) => walletLedgerEntryFromRow(row));
  }
}
