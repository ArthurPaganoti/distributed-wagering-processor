import { DomainError } from '../../../../core/errors/domain.error.js';
import type { WagerTransactionKind } from '../wager-transaction-kind.js';

export class NoLedgerEffectError extends DomainError {
  constructor(readonly kind: WagerTransactionKind) {
    super(
      'NO_LEDGER_EFFECT',
      `A transaction of kind ${kind} does not move the balance and has no ledger direction`,
    );
  }
}
