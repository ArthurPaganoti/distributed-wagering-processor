import { ApplicationError } from '../../../../shared/errors/application.error.js';

export class ConcurrentWalletUpdateError extends ApplicationError {
  constructor(
    readonly walletId: string,
    readonly expectedVersion: number,
  ) {
    super(
      'CONCURRENT_WALLET_UPDATE',
      `The wallet ${walletId} was no longer at version ${String(expectedVersion)} when the movement was recorded`,
    );
  }
}
