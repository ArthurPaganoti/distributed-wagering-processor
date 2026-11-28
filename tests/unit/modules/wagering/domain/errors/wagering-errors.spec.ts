import { describe, expect, it } from 'bun:test';
import { InvalidTransactionAmountError } from '../../../../../../src/modules/wagering/domain/errors/invalid-transaction-amount.error.js';
import { InvalidTransactionStateError } from '../../../../../../src/modules/wagering/domain/errors/invalid-transaction-state.error.js';
import { KindNotSubmittableError } from '../../../../../../src/modules/wagering/domain/errors/kind-not-submittable.error.js';
import { NoLedgerEffectError } from '../../../../../../src/modules/wagering/domain/errors/no-ledger-effect.error.js';
import { NotWaitingForReferenceError } from '../../../../../../src/modules/wagering/domain/errors/not-waiting-for-reference.error.js';
import { ReferenceNotAllowedError } from '../../../../../../src/modules/wagering/domain/errors/reference-not-allowed.error.js';
import { ReferenceRequiredError } from '../../../../../../src/modules/wagering/domain/errors/reference-required.error.js';
import { ReservedProviderError } from '../../../../../../src/modules/wagering/domain/errors/reserved-provider.error.js';
import { Money } from '../../../../../../src/shared/domain/money/money.js';
import { DomainError } from '../../../../../../src/shared/errors/domain.error.js';

describe('InvalidTransactionStateError', () => {
  it('carries a stable code, the transaction and both statuses', () => {
    const error = new InvalidTransactionStateError(
      'transaction-1',
      'PROCESSED',
      'REJECTED',
    );

    expect(error.code).toBe('INVALID_TRANSACTION_STATE');
    expect(error.transactionId).toBe('transaction-1');
    expect(error.currentStatus).toBe('PROCESSED');
    expect(error.requestedStatus).toBe('REJECTED');
    expect(error.message).toBe(
      'Transaction transaction-1 cannot go from PROCESSED to REJECTED',
    );
  });
});

describe('ReferenceRequiredError', () => {
  it('carries a stable code and the kind', () => {
    const error = new ReferenceRequiredError('REFUND');

    expect(error.code).toBe('REFERENCE_REQUIRED');
    expect(error.kind).toBe('REFUND');
    expect(error.message).toBe(
      'A transaction of kind REFUND needs a referenced transaction',
    );
  });
});

describe('ReferenceNotAllowedError', () => {
  it('carries a stable code and the kind', () => {
    const error = new ReferenceNotAllowedError('BET');

    expect(error.code).toBe('REFERENCE_NOT_ALLOWED');
    expect(error.kind).toBe('BET');
    expect(error.message).toBe(
      'A transaction of kind BET cannot reference another transaction',
    );
  });
});

describe('KindNotSubmittableError', () => {
  it('carries a stable code and the kind', () => {
    const error = new KindNotSubmittableError('OPENING');

    expect(error.code).toBe('KIND_NOT_SUBMITTABLE');
    expect(error.kind).toBe('OPENING');
    expect(error.message).toBe(
      'A transaction of kind OPENING is internal and cannot be submitted by a provider',
    );
  });
});

describe('ReservedProviderError', () => {
  it('carries a stable code and the provider', () => {
    const error = new ReservedProviderError('internal');

    expect(error.code).toBe('RESERVED_PROVIDER');
    expect(error.providerId).toBe('internal');
    expect(error.message).toBe(
      'The provider internal is reserved for internal transactions',
    );
  });
});

describe('InvalidTransactionAmountError', () => {
  it('carries a stable code, the kind and the amount', () => {
    const receivedAmount = Money.from({ amount: '0.00', currency: 'BRL' });
    const error = new InvalidTransactionAmountError('BET', receivedAmount);

    expect(error.code).toBe('INVALID_TRANSACTION_AMOUNT');
    expect(error.kind).toBe('BET');
    expect(error.receivedAmount).toBe(receivedAmount);
    expect(error.message).toBe(
      'The amount 0.00 BRL is not valid for a transaction of kind BET',
    );
  });
});

describe('NoLedgerEffectError', () => {
  it('carries a stable code and the kind', () => {
    const error = new NoLedgerEffectError('LOSS');

    expect(error.code).toBe('NO_LEDGER_EFFECT');
    expect(error.kind).toBe('LOSS');
    expect(error.message).toBe(
      'A transaction of kind LOSS does not move the balance and has no ledger direction',
    );
  });
});

describe('wagering domain errors', () => {
  it.each([
    [
      'InvalidTransactionStateError',
      new InvalidTransactionStateError('transaction-1', 'FAILED', 'PROCESSED'),
    ],
    ['ReferenceRequiredError', new ReferenceRequiredError('ROLLBACK')],
    ['ReferenceNotAllowedError', new ReferenceNotAllowedError('BET')],
    ['KindNotSubmittableError', new KindNotSubmittableError('OPENING')],
    ['ReservedProviderError', new ReservedProviderError('internal')],
    [
      'InvalidTransactionAmountError',
      new InvalidTransactionAmountError(
        'WIN',
        Money.from({ amount: '0', currency: 'BRL' }),
      ),
    ],
    ['NoLedgerEffectError', new NoLedgerEffectError('LOSS')],
  ])('%s is a domain error with its own name', (expectedName, error) => {
    expect(error).toBeInstanceOf(DomainError);
    expect(error.name).toBe(expectedName);
  });
});

describe('NotWaitingForReferenceError', () => {
  it('carries a stable code, the transaction and its status', () => {
    const error = new NotWaitingForReferenceError('transaction-1', 'PROCESSED');

    expect(error).toBeInstanceOf(DomainError);
    expect(error.code).toBe('NOT_WAITING_FOR_REFERENCE');
    expect(error.transactionId).toBe('transaction-1');
    expect(error.currentStatus).toBe('PROCESSED');
    expect(error.message).toBe(
      'Transaction transaction-1 is PROCESSED and is not waiting for its reference',
    );
  });
});
