import { ApplicationError } from '../../../../shared/errors/application.error.js';

export class WalletNotFoundError extends ApplicationError {
  constructor(readonly walletId: string) {
    super('WALLET_NOT_FOUND', `The wallet ${walletId} does not exist`);
  }
}
