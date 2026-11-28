import { describe, expect, it } from 'bun:test';
import { InsufficientFundsError } from '../../../../../../src/modules/wallet/domain/errors/insufficient-funds.error.js';
import { InvalidCheckedEntriesError } from '../../../../../../src/modules/wallet/domain/errors/invalid-checked-entries.error.js';
import { InvalidLedgerEntryError } from '../../../../../../src/modules/wallet/domain/errors/invalid-ledger-entry.error.js';
import { NegativeInitialBalanceError } from '../../../../../../src/modules/wallet/domain/errors/negative-initial-balance.error.js';
import { NonPositiveAmountError } from '../../../../../../src/modules/wallet/domain/errors/non-positive-amount.error.js';
import { OpeningMovementRequiredError } from '../../../../../../src/modules/wallet/domain/errors/opening-movement-required.error.js';
import { Money } from '../../../../../../src/shared/domain/money/money.js';
import { DomainError } from '../../../../../../src/shared/errors/domain.error.js';

function brl(amount: string): Money {
  return Money.from({ amount, currency: 'BRL' });
}

describe('InsufficientFundsError', () => {
  it('carries a stable code, the wallet, its balance and the requested amount', () => {
    const balance = brl('20.00');
    const requestedAmount = brl('80.00');
    const error = new InsufficientFundsError(
      'wallet-1',
      balance,
      requestedAmount,
    );

    expect(error.code).toBe('INSUFFICIENT_FUNDS');
    expect(error.walletId).toBe('wallet-1');
    expect(error.balance).toBe(balance);
    expect(error.requestedAmount).toBe(requestedAmount);
    expect(error.message).toBe(
      'Wallet wallet-1 has 20.00 BRL and cannot be debited 80.00 BRL',
    );
  });

  it('is a domain error with its own name', () => {
    const error = new InsufficientFundsError('wallet-1', brl('0'), brl('1'));

    expect(error).toBeInstanceOf(DomainError);
    expect(error.name).toBe('InsufficientFundsError');
  });
});

describe('NonPositiveAmountError', () => {
  it('carries a stable code and the amount it received', () => {
    const receivedAmount = brl('0.00');
    const error = new NonPositiveAmountError(receivedAmount);

    expect(error.code).toBe('NON_POSITIVE_AMOUNT');
    expect(error.receivedAmount).toBe(receivedAmount);
    expect(error.message).toBe(
      'A wallet movement needs an amount greater than zero, but received 0.00 BRL',
    );
  });

  it('is a domain error with its own name', () => {
    const error = new NonPositiveAmountError(brl('0'));

    expect(error).toBeInstanceOf(DomainError);
    expect(error.name).toBe('NonPositiveAmountError');
  });
});

describe('NegativeInitialBalanceError', () => {
  it('carries a stable code and the balance it received', () => {
    const receivedBalance = brl('5.00').negate();
    const error = new NegativeInitialBalanceError(receivedBalance);

    expect(error.code).toBe('NEGATIVE_INITIAL_BALANCE');
    expect(error.receivedBalance).toBe(receivedBalance);
    expect(error.message).toBe(
      'A wallet cannot be opened with a negative balance, but received -5.00 BRL',
    );
  });

  it('is a domain error with its own name', () => {
    const error = new NegativeInitialBalanceError(brl('1').negate());

    expect(error).toBeInstanceOf(DomainError);
    expect(error.name).toBe('NegativeInitialBalanceError');
  });
});

describe('OpeningMovementRequiredError', () => {
  it('carries a stable code and the wallet', () => {
    const error = new OpeningMovementRequiredError('wallet-1');

    expect(error.code).toBe('OPENING_MOVEMENT_REQUIRED');
    expect(error.walletId).toBe('wallet-1');
    expect(error.message).toBe(
      'Wallet wallet-1 has a positive initial balance and needs an opening movement for its ledger entry',
    );
  });

  it('is a domain error with its own name', () => {
    const error = new OpeningMovementRequiredError('wallet-1');

    expect(error).toBeInstanceOf(DomainError);
    expect(error.name).toBe('OpeningMovementRequiredError');
  });
});

describe('InvalidLedgerEntryError', () => {
  it('carries a stable code, the entry and the reason', () => {
    const error = new InvalidLedgerEntryError('ledger-entry-1', 'some reason');

    expect(error.code).toBe('INVALID_LEDGER_ENTRY');
    expect(error.ledgerEntryId).toBe('ledger-entry-1');
    expect(error.reason).toBe('some reason');
    expect(error.message).toBe(
      'Invalid ledger entry ledger-entry-1: some reason',
    );
  });

  it('is a domain error with its own name', () => {
    const error = new InvalidLedgerEntryError('ledger-entry-1', 'some reason');

    expect(error).toBeInstanceOf(DomainError);
    expect(error.name).toBe('InvalidLedgerEntryError');
  });
});

describe('InvalidCheckedEntriesError', () => {
  it('carries a stable code and the count it received', () => {
    const error = new InvalidCheckedEntriesError(-1);

    expect(error).toBeInstanceOf(DomainError);
    expect(error.code).toBe('INVALID_CHECKED_ENTRIES');
    expect(error.receivedCount).toBe(-1);
    expect(error.message).toBe(
      'A reconciliation needs a whole number of checked entries, zero or more, but received -1',
    );
  });
});
