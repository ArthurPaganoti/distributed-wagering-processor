import type { Wallet } from '../../domain/wallet.js';
import type { WalletLedgerEntry } from '../../domain/wallet-ledger-entry.js';

export abstract class WalletReaderPort {
  abstract findById(walletId: string): Promise<Wallet | undefined>;

  abstract listLedgerEntries(
    walletId: string,
    afterWalletVersion: number,
    limit: number,
  ): Promise<WalletLedgerEntry[]>;
}
