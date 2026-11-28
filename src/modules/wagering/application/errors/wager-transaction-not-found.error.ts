import { ApplicationError } from '../../../../shared/errors/application.error.js';

export class WagerTransactionNotFoundError extends ApplicationError {
  constructor(readonly transactionDescription: string) {
    super(
      'TRANSACTION_NOT_FOUND',
      `The wager transaction ${transactionDescription} does not exist`,
    );
  }
}
