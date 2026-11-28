import { describe, expect, it } from 'bun:test';
import {
  LedgerEffect,
  ReferenceRequirement,
  reversalKinds,
  submittableKinds,
  wagerTransactionKindPolicies,
} from '../../../../../../src/modules/wagering/domain/services/wager-transaction-kind-policy.js';

describe('ReferenceRequirement', () => {
  it('has the three ways a kind can treat a reference', () => {
    expect(ReferenceRequirement).toEqual({
      Required: 'REQUIRED',
      Optional: 'OPTIONAL',
      Forbidden: 'FORBIDDEN',
    });
  });
});

describe('LedgerEffect', () => {
  it('has the four effects a kind can have on the ledger', () => {
    expect(LedgerEffect).toEqual({
      Debit: 'DEBIT',
      Credit: 'CREDIT',
      None: 'NONE',
      InverseOfReference: 'INVERSE_OF_REFERENCE',
    });
  });
});

describe('wagerTransactionKindPolicies', () => {
  it('keeps opening internal, credits the wallet and accepts no reference', () => {
    expect(wagerTransactionKindPolicies.OPENING).toEqual({
      submittable: false,
      referenceRequirement: 'FORBIDDEN',
      allowedReferenceKinds: [],
      ledgerEffect: 'CREDIT',
      reversal: false,
      allowsZeroAmount: false,
    });
  });

  it('debits a bet and accepts no reference', () => {
    expect(wagerTransactionKindPolicies.BET).toEqual({
      submittable: true,
      referenceRequirement: 'FORBIDDEN',
      allowedReferenceKinds: [],
      ledgerEffect: 'DEBIT',
      reversal: false,
      allowsZeroAmount: false,
    });
  });

  it('credits a win that may reference a bet', () => {
    expect(wagerTransactionKindPolicies.WIN).toEqual({
      submittable: true,
      referenceRequirement: 'OPTIONAL',
      allowedReferenceKinds: ['BET'],
      ledgerEffect: 'CREDIT',
      reversal: false,
      allowsZeroAmount: false,
    });
  });

  it('records a loss without moving the balance, with an optional bet reference and a zero amount allowed', () => {
    expect(wagerTransactionKindPolicies.LOSS).toEqual({
      submittable: true,
      referenceRequirement: 'OPTIONAL',
      allowedReferenceKinds: ['BET'],
      ledgerEffect: 'NONE',
      reversal: false,
      allowsZeroAmount: true,
    });
  });

  it('credits a refund that must reverse a bet', () => {
    expect(wagerTransactionKindPolicies.REFUND).toEqual({
      submittable: true,
      referenceRequirement: 'REQUIRED',
      allowedReferenceKinds: ['BET'],
      ledgerEffect: 'CREDIT',
      reversal: true,
      allowsZeroAmount: false,
    });
  });

  it('inverts the reference of a rollback, which must reverse a bet, a win or a refund', () => {
    expect(wagerTransactionKindPolicies.ROLLBACK).toEqual({
      submittable: true,
      referenceRequirement: 'REQUIRED',
      allowedReferenceKinds: ['BET', 'WIN', 'REFUND'],
      ledgerEffect: 'INVERSE_OF_REFERENCE',
      reversal: true,
      allowsZeroAmount: false,
    });
  });
});

describe('kinds derived from the policies', () => {
  it('lists the kinds a provider can submit', () => {
    expect(submittableKinds).toEqual([
      'BET',
      'WIN',
      'LOSS',
      'REFUND',
      'ROLLBACK',
    ]);
  });

  it('lists the kinds that reverse another transaction', () => {
    expect(reversalKinds).toEqual(['REFUND', 'ROLLBACK']);
  });
});
