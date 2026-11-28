import type { Money } from '../../../../core/domain/money/money.js';
import { DomainError } from '../../../../core/errors/domain.error.js';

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
