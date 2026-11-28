import { DomainError } from '../../../../shared/errors/domain.error.js';

export class OpeningMovementRequiredError extends DomainError {
  constructor(readonly walletId: string) {
    super(
      'OPENING_MOVEMENT_REQUIRED',
      `Wallet ${walletId} has a positive initial balance and needs an opening movement for its ledger entry`,
    );
  }
}
