import { describe, expect, it } from 'bun:test';
import {
  firstWalletVersion,
  isValidWalletVersion,
} from '../../../../../../src/modules/wallet/domain/value-objects/wallet-version.js';

describe('wallet version', () => {
  it('starts at 1', () => {
    expect(firstWalletVersion).toBe(1);
  });

  it.each([1, 2, 1_000_000])('accepts %i', (version) => {
    expect(isValidWalletVersion(version)).toBe(true);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])(
    'refuses %d',
    (version) => {
      expect(isValidWalletVersion(version)).toBe(false);
    },
  );
});
