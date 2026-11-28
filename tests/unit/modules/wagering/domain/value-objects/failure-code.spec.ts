import { describe, expect, it } from 'bun:test';
import {
  InfrastructureFailureCode,
  RejectionCode,
} from '../../../../../../src/modules/wagering/domain/value-objects/failure-code.js';

describe('RejectionCode', () => {
  it('has a stable code for every business rejection', () => {
    expect(RejectionCode).toEqual({
      InsufficientFunds: 'INSUFFICIENT_FUNDS',
      ReversalWouldOverdraw: 'REVERSAL_WOULD_OVERDRAW',
      ReferenceNotFound: 'REFERENCE_NOT_FOUND',
      ReferenceMismatch: 'REFERENCE_MISMATCH',
      ReferenceNotProcessed: 'REFERENCE_NOT_PROCESSED',
      InvalidReferenceKind: 'INVALID_REFERENCE_KIND',
      AlreadyReversed: 'ALREADY_REVERSED',
      AmountMismatch: 'AMOUNT_MISMATCH',
      CurrencyMismatch: 'CURRENCY_MISMATCH',
      WalletOwnerMismatch: 'WALLET_OWNER_MISMATCH',
      AmountOutOfRange: 'AMOUNT_OUT_OF_RANGE',
    });
  });

  it('keeps a bet without funds apart from a reversal that would overdraw', () => {
    expect(RejectionCode.InsufficientFunds).not.toBe(
      RejectionCode.ReversalWouldOverdraw,
    );
  });
});

describe('InfrastructureFailureCode', () => {
  it('has a stable code for a permanent processing failure', () => {
    expect(InfrastructureFailureCode).toEqual({
      ProcessingFailed: 'PROCESSING_FAILED',
    });
  });

  it('never repeats a business rejection code', () => {
    const rejectionCodes: readonly string[] = Object.values(RejectionCode);

    for (const failureCode of Object.values(InfrastructureFailureCode)) {
      expect(rejectionCodes).not.toContain(failureCode);
    }
  });
});
