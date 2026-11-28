import { DomainError } from '../../../../shared/errors/domain.error.js';
import type { WagerTransactionKind } from '../value-objects/wager-transaction-kind.js';

export class KindNotSubmittableError extends DomainError {
  constructor(readonly kind: WagerTransactionKind) {
    super(
      'KIND_NOT_SUBMITTABLE',
      `A transaction of kind ${kind} is internal and cannot be submitted by a provider`,
    );
  }
}
