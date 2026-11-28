import type { Wallet } from '../../../domain/entities/wallet.js';
import { WalletNotFoundError } from '../../errors/wallet-not-found.error.js';
import type { WalletReaderPort } from '../../ports/wallet-reader.port.js';

export class GetWalletUseCase {
  constructor(private readonly wallets: WalletReaderPort) {}

  async execute(walletId: string): Promise<Wallet> {
    const wallet = await this.wallets.findById(walletId);

    if (wallet === undefined) {
      throw new WalletNotFoundError(walletId);
    }

    return wallet;
  }
}
