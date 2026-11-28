import { ApplicationError } from '../../../../shared/errors/application.error.js';

export class WalletAlreadyExistsError extends ApplicationError {
  constructor(
    readonly playerId: string,
    readonly currency: string,
  ) {
    super(
      'WALLET_ALREADY_EXISTS',
      `The player ${playerId} already has a wallet in ${currency}`,
    );
  }
}
