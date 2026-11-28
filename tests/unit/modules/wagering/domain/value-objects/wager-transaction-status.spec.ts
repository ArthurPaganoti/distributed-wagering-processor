import { describe, expect, it } from 'bun:test';
import {
  allowedStatusTransitions,
  WagerTransactionStatus,
} from '../../../../../../src/modules/wagering/domain/value-objects/wager-transaction-status.js';

describe('WagerTransactionStatus', () => {
  it('has exactly the five statuses of the challenge with their stored values', () => {
    expect(WagerTransactionStatus).toEqual({
      Pending: 'PENDING',
      PendingReference: 'PENDING_REFERENCE',
      Processed: 'PROCESSED',
      Rejected: 'REJECTED',
      Failed: 'FAILED',
    });
  });
});

describe('allowedStatusTransitions', () => {
  it('lets a pending transaction wait for its reference or finish in any terminal status', () => {
    expect(allowedStatusTransitions.PENDING).toEqual([
      'PENDING_REFERENCE',
      'PROCESSED',
      'REJECTED',
      'FAILED',
    ]);
  });

  it('lets a transaction waiting for its reference only finish in a terminal status', () => {
    expect(allowedStatusTransitions.PENDING_REFERENCE).toEqual([
      'PROCESSED',
      'REJECTED',
      'FAILED',
    ]);
  });

  it.each(['PROCESSED', 'REJECTED', 'FAILED'] as const)(
    'never lets a %s transaction change again',
    (status) => {
      expect(allowedStatusTransitions[status]).toEqual([]);
    },
  );

  it('never goes back to pending', () => {
    for (const nextStatuses of Object.values(allowedStatusTransitions)) {
      expect(nextStatuses).not.toContain('PENDING');
    }
  });
});
