import type { MikroORM } from '@mikro-orm/postgresql';
import { WalletReaderPort } from '../../../src/modules/wallet/application/ports/wallet-reader.port.js';
import type { Wallet } from '../../../src/modules/wallet/domain/wallet.js';
import type { WalletLedgerEntry } from '../../../src/modules/wallet/domain/wallet-ledger-entry.js';
import { walletFromRow } from '../mappers/wallet.mapper.js';
import { walletLedgerEntryFromRow } from '../mappers/wallet-ledger-entry.mapper.js';
import { WalletRecord } from '../records/wallet.record.js';
import { WalletLedgerEntryRecord } from '../records/wallet-ledger-entry.record.js';
import { translateTransientFailure } from '../translate-transient-failure.js';

export class MikroOrmWalletReader extends WalletReaderPort {
  constructor(private readonly objectRelationalMapper: MikroORM) {
    super();
  }

  async findById(walletId: string): Promise<Wallet | undefined> {
    const row = await translateTransientFailure(() =>
      this.objectRelationalMapper.em
        .fork()
        .findOne(WalletRecord, { id: walletId }, { disableIdentityMap: true }),
    );
    return row === null ? undefined : walletFromRow(row);
  }

  async listLedgerEntries(
    walletId: string,
    afterWalletVersion: number,
    limit: number,
  ): Promise<WalletLedgerEntry[]> {
    const rows = await translateTransientFailure(() =>
      this.objectRelationalMapper.em.fork().find(
        WalletLedgerEntryRecord,
        { walletId, walletVersion: { $gt: afterWalletVersion } },
        {
          orderBy: { walletVersion: 'asc' },
          limit,
          disableIdentityMap: true,
        },
      ),
    );
    return rows.map((row) => walletLedgerEntryFromRow(row));
  }
}
