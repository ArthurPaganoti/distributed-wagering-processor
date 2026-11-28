import type { Money } from '../../../../shared/domain/money/money.js';
import { DomainError } from '../../../../shared/errors/domain.error.js';

export class InsufficientFundsError extends DomainError {
  constructor(
    readonly walletId: string,
    readonly balance: Money,
    readonly requestedAmount: Money,
  ) {
    super(
      'INSUFFICIENT_FUNDS',
      `Wallet ${walletId} has ${balance.toString()} and cannot be debited ${requestedAmount.toString()}`,
    );
  }
}
