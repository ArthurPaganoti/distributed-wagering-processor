import { describe, expect, it } from 'bun:test';
import { errorCodeOf } from '../../../../src/shared/errors/error-code-of.js';

describe('errorCodeOf', () => {
  it('reads the code of an error', () => {
    expect(
      errorCodeOf(Object.assign(new Error('x'), { code: 'WALLET_NOT_FOUND' })),
    ).toBe('WALLET_NOT_FOUND');
  });

  it('reads the code of any object', () => {
    expect(errorCodeOf({ code: 'ECONNREFUSED' })).toBe('ECONNREFUSED');
  });

  it.each([
    ['an error without a code', new Error('x')],
    ['a code that is not text', { code: 42 }],
    ['text', 'failure'],
    ['null', null],
    ['nothing', undefined],
  ])('has no code for %s', (_description, error) => {
    expect(errorCodeOf(error)).toBeUndefined();
  });
});
