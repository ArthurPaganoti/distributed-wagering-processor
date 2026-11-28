import type { Money } from '../../../../core/domain/money/money.js';
import type { WalletLedgerEntry } from '../../domain/wallet-ledger-entry.js';
import type { Wallet } from '../../domain/wallet.js';

export interface WalletReconciliationTotals {
  readonly storedBalance: Money;
  readonly calculatedBalance: Money;
  readonly checkedEntries: number;
}

export abstract class WalletReaderPort {
  abstract findById(walletId: string): Promise<Wallet | undefined>;

  abstract listLedgerEntries(
    walletId: string,
    afterWalletVersion: number,
    limit: number,
  ): Promise<WalletLedgerEntry[]>;

  abstract reconciliationTotalsOf(
    walletId: string,
  ): Promise<WalletReconciliationTotals | undefined>;
}
