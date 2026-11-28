import { describe, expect, it } from 'bun:test';
import { ReferenceOutcome } from '../../../../../../src/modules/wagering/domain/services/reference-evaluation.js';

describe('ReferenceOutcome', () => {
  it('has the three possible outcomes of a reference evaluation', () => {
    expect(ReferenceOutcome).toEqual({
      Accepted: 'ACCEPTED',
      Waiting: 'WAITING',
      Rejected: 'REJECTED',
    });
  });
});
