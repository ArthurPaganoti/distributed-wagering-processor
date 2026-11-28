import type { WalletLedgerEntry } from '../../../domain/entities/wallet-ledger-entry.js';
import { WalletNotFoundError } from '../../errors/wallet-not-found.error.js';
import type { WalletReaderPort } from '../../ports/wallet-reader.port.js';

export interface ListWalletLedgerQuery {
  readonly walletId: string;
  readonly afterWalletVersion: number | undefined;
  readonly limit: number;
}

export interface WalletLedgerPage {
  readonly entries: readonly WalletLedgerEntry[];
  readonly nextAfterWalletVersion: number | undefined;
}

const startOfLedger = 0;
const lookaheadEntries = 1;

export class ListWalletLedgerUseCase {
  constructor(private readonly wallets: WalletReaderPort) {}

  async execute(query: ListWalletLedgerQuery): Promise<WalletLedgerPage> {
    const wallet = await this.wallets.findById(query.walletId);

    if (wallet === undefined) {
      throw new WalletNotFoundError(query.walletId);
    }

    const afterWalletVersion = query.afterWalletVersion ?? startOfLedger;
    const limitWithLookahead = query.limit + lookaheadEntries;
    const entries = await this.wallets.listLedgerEntries(
      query.walletId,
      afterWalletVersion,
      limitWithLookahead,
    );

    const page = entries.slice(0, query.limit);
    const hasNextPage = entries.length > query.limit;
    const nextAfterWalletVersion = hasNextPage
      ? page.at(-1)?.walletVersion
      : undefined;

    return { entries: page, nextAfterWalletVersion };
  }
}
