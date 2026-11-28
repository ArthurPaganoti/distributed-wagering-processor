import { DomainError } from '../../../../core/errors/domain.error.js';
import type { WagerTransactionKind } from '../wager-transaction-kind.js';

export class ReferenceRequiredError extends DomainError {
  constructor(readonly kind: WagerTransactionKind) {
    super(
      'REFERENCE_REQUIRED',
      `A transaction of kind ${kind} needs a referenced transaction`,
    );
  }
}
