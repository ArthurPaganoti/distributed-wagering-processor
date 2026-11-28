import type { WalletLedgerEntry } from '../../domain/wallet-ledger-entry.js';
import { WalletNotFoundError } from '../errors/wallet-not-found.error.js';
import type { WalletReaderPort } from '../ports/wallet-reader.port.js';

export interface ListWalletLedgerQuery {
  readonly walletId: string;
  readonly afterWalletVersion: number | undefined;
  readonly limit: number;
}

export interface WalletLedgerPage {
  readonly entries: readonly WalletLedgerEntry[];
  readonly nextAfterWalletVersion: number | undefined;
}

export class ListWalletLedgerUseCase {
  constructor(private readonly wallets: WalletReaderPort) {}

  async execute(query: ListWalletLedgerQuery): Promise<WalletLedgerPage> {
    if ((await this.wallets.findById(query.walletId)) === undefined) {
      throw new WalletNotFoundError(query.walletId);
    }
    const entries = await this.wallets.listLedgerEntries(
      query.walletId,
      query.afterWalletVersion ?? 0,
      query.limit + 1,
    );
    const page = entries.slice(0, query.limit);
    const lastEntry = page.at(-1);
    return {
      entries: page,
      nextAfterWalletVersion:
        entries.length > query.limit ? lastEntry?.walletVersion : undefined,
    };
  }
}
