import type { MikroORM } from '@mikro-orm/postgresql';
import {
  WalletReaderPort,
  type WalletReconciliationTotals,
} from '../../../src/modules/wallet/application/ports/wallet-reader.port.js';
import type { WalletLedgerEntry } from '../../../src/modules/wallet/domain/entities/wallet-ledger-entry.js';
import type { Wallet } from '../../../src/modules/wallet/domain/entities/wallet.js';
import { Money } from '../../../src/shared/domain/money/money.js';
import { walletLedgerEntryFromRow } from '../mappers/wallet-ledger-entry.mapper.js';
import { walletFromRow } from '../mappers/wallet.mapper.js';
import { readOnlyQuery, readOptions } from '../read-only-query.js';
import { WalletLedgerEntryRecord } from '../records/wallet-ledger-entry.record.js';
import { WalletRecord } from '../records/wallet.record.js';

interface ReconciliationTotalsRow {
  readonly stored_balance: string;
  readonly currency: string;
  readonly credited: string;
  readonly debited: string;
  readonly checked_entries: number;
}

const reconciliationTotalsSql = `
  SELECT
    wallet.balance::text AS stored_balance,
    wallet.currency,
    COALESCE(SUM(entry.amount) FILTER (WHERE entry.direction = 'CREDIT'), 0)::numeric(20, 2)::text AS credited,
    COALESCE(SUM(entry.amount) FILTER (WHERE entry.direction = 'DEBIT'), 0)::numeric(20, 2)::text AS debited,
    COUNT(entry.id)::int AS checked_entries
  FROM wallets wallet
  LEFT JOIN wallet_ledger_entries entry ON entry.wallet_id = wallet.id
  WHERE wallet.id = ?
  GROUP BY wallet.id
`;

function reconciliationTotalsFromRow(
  row: ReconciliationTotalsRow,
): WalletReconciliationTotals {
  const moneyOf = (amount: string) =>
    Money.from({ amount, currency: row.currency });

  return {
    storedBalance: moneyOf(row.stored_balance),
    calculatedBalance: moneyOf(row.credited).subtract(moneyOf(row.debited)),
    checkedEntries: row.checked_entries,
  };
}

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

  async reconciliationTotalsOf(
    walletId: string,
  ): Promise<WalletReconciliationTotals | undefined> {
    const [row] = await readOnlyQuery(
      this.objectRelationalMapper,
      (entityManager) =>
        entityManager
          .getConnection()
          .execute<ReconciliationTotalsRow[]>(reconciliationTotalsSql, [
            walletId,
          ]),
    );

    return row === undefined ? undefined : reconciliationTotalsFromRow(row);
  }
}
