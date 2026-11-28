import { describe, expect, it } from 'bun:test';
import { WagerTransactionKind } from '../../../../../../src/modules/wagering/domain/value-objects/wager-transaction-kind.js';

describe('WagerTransactionKind', () => {
  it('has exactly the six kinds of the challenge with their stored values', () => {
    expect(WagerTransactionKind).toEqual({
      Opening: 'OPENING',
      Bet: 'BET',
      Win: 'WIN',
      Loss: 'LOSS',
      Refund: 'REFUND',
      Rollback: 'ROLLBACK',
    });
  });
});
