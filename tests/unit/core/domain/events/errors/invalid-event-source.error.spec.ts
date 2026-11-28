import { describe, expect, it } from 'bun:test';
import { InvalidEventSourceError } from '../../../../../../src/core/domain/events/errors/invalid-event-source.error.js';
import { DomainError } from '../../../../../../src/core/errors/domain.error.js';

describe('InvalidEventSourceError', () => {
  it('carries a stable code, the event type and the reason', () => {
    const error = new InvalidEventSourceError(
      'WagerTransactionProcessed',
      'transaction transaction-1 is PENDING, not PROCESSED',
    );

    expect(error.code).toBe('INVALID_EVENT_SOURCE');
    expect(error.eventType).toBe('WagerTransactionProcessed');
    expect(error.reason).toBe(
      'transaction transaction-1 is PENDING, not PROCESSED',
    );
    expect(error.message).toBe(
      'Cannot create WagerTransactionProcessed: transaction transaction-1 is PENDING, not PROCESSED',
    );
  });

  it('is a domain error with its own name', () => {
    const error = new InvalidEventSourceError('SomethingHappened', 'reason');

    expect(error).toBeInstanceOf(DomainError);
    expect(error.name).toBe('InvalidEventSourceError');
  });
});
