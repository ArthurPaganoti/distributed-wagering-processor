import { ApplicationError } from '../../../../shared/errors/application.error.js';

export class IdempotencyKeyConflictError extends ApplicationError {
  constructor(
    readonly providerId: string,
    readonly idempotencyKey: string,
  ) {
    super(
      'IDEMPOTENCY_KEY_CONFLICT',
      `The idempotency key ${idempotencyKey} of provider ${providerId} was already used with a different payload`,
    );
  }
}
