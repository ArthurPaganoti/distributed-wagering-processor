import { ApplicationError } from '../../../../shared/errors/application.error.js';

export class ExternalTransactionConflictError extends ApplicationError {
  constructor(
    readonly providerId: string,
    readonly externalTransactionId: string,
  ) {
    super(
      'EXTERNAL_TRANSACTION_CONFLICT',
      `The transaction ${externalTransactionId} of provider ${providerId} was already submitted with another idempotency key`,
    );
  }
}
