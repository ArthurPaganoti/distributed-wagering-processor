import { ApplicationError } from '../../../../core/errors/application.error.js';

export class WagerTransactionNotFoundError extends ApplicationError {
  constructor(readonly lookup: string) {
    super(
      'TRANSACTION_NOT_FOUND',
      `The wager transaction ${lookup} does not exist`,
    );
  }
}
