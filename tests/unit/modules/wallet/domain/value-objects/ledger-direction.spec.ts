import { describe, expect, it } from 'bun:test';
import { LedgerDirection } from '../../../../../../src/modules/wallet/domain/value-objects/ledger-direction.js';

describe('LedgerDirection', () => {
  it('has exactly the debit and credit directions with their stored values', () => {
    expect(LedgerDirection).toEqual({ Debit: 'DEBIT', Credit: 'CREDIT' });
  });
});
