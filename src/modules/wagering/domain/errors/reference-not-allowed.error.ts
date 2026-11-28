import { DomainError } from '../../../../shared/errors/domain.error.js';
import type { WagerTransactionKind } from '../value-objects/wager-transaction-kind.js';

export class ReferenceNotAllowedError extends DomainError {
  constructor(readonly kind: WagerTransactionKind) {
    super(
      'REFERENCE_NOT_ALLOWED',
      `A transaction of kind ${kind} cannot reference another transaction`,
    );
  }
}
