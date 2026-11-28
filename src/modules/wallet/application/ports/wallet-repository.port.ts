import type { WalletLedgerEntry } from '../../domain/entities/wallet-ledger-entry.js';
import type { Wallet } from '../../domain/entities/wallet.js';

export abstract class WalletRepositoryPort {
  abstract findForUpdate(walletId: string): Promise<Wallet | undefined>;

  abstract add(wallet: Wallet): Promise<void>;

  abstract appendLedgerEntry(entry: WalletLedgerEntry): Promise<void>;

  abstract recordMovement(
    wallet: Wallet,
    entry: WalletLedgerEntry,
  ): Promise<void>;
}
