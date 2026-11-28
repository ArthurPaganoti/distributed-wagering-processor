import { describe, expect, it } from 'bun:test';
import { ExternalTransactionConflictError } from '../../../../../../src/modules/wagering/application/errors/external-transaction-conflict.error.js';
import { IdempotencyKeyConflictError } from '../../../../../../src/modules/wagering/application/errors/idempotency-key-conflict.error.js';
import { WagerTransactionNotFoundError } from '../../../../../../src/modules/wagering/application/errors/wager-transaction-not-found.error.js';
import { ApplicationError } from '../../../../../../src/shared/errors/application.error.js';

describe('IdempotencyKeyConflictError', () => {
  it('carries a stable code, the provider and the key', () => {
    const error = new IdempotencyKeyConflictError(
      'provider-a',
      'provider-a:transaction-1',
    );

    expect(error).toBeInstanceOf(ApplicationError);
    expect(error.name).toBe('IdempotencyKeyConflictError');
    expect(error.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    expect(error.providerId).toBe('provider-a');
    expect(error.idempotencyKey).toBe('provider-a:transaction-1');
    expect(error.message).toBe(
      'The idempotency key provider-a:transaction-1 of provider provider-a was already used with a different payload',
    );
  });
});

describe('ExternalTransactionConflictError', () => {
  it('carries a stable code, the provider and the external transaction', () => {
    const error = new ExternalTransactionConflictError(
      'provider-a',
      'transaction-1',
    );

    expect(error).toBeInstanceOf(ApplicationError);
    expect(error.name).toBe('ExternalTransactionConflictError');
    expect(error.code).toBe('EXTERNAL_TRANSACTION_CONFLICT');
    expect(error.providerId).toBe('provider-a');
    expect(error.externalTransactionId).toBe('transaction-1');
    expect(error.message).toBe(
      'The transaction transaction-1 of provider provider-a was already submitted with another idempotency key',
    );
  });
});

describe('WagerTransactionNotFoundError', () => {
  it('carries a stable code and what was looked for', () => {
    const error = new WagerTransactionNotFoundError('transaction-1');

    expect(error).toBeInstanceOf(ApplicationError);
    expect(error.name).toBe('WagerTransactionNotFoundError');
    expect(error.code).toBe('TRANSACTION_NOT_FOUND');
    expect(error.transactionDescription).toBe('transaction-1');
    expect(error.message).toBe(
      'The wager transaction transaction-1 does not exist',
    );
  });
});
