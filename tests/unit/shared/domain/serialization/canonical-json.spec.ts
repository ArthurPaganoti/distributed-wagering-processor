import { describe, expect, it } from 'bun:test';
import { canonicalJsonOf } from '../../../../../src/shared/domain/serialization/canonical-json.js';

describe('canonicalJsonOf', () => {
  it('sorts the keys at every level', () => {
    expect(canonicalJsonOf({ b: 1, a: { d: [{ y: 2, x: 1 }], c: 3 } })).toBe(
      '{"a":{"c":3,"d":[{"x":1,"y":2}]},"b":1}',
    );
  });

  it('drops undefined fields and keeps null ones', () => {
    expect(canonicalJsonOf({ kept: null, dropped: undefined })).toBe(
      '{"kept":null}',
    );
  });

  it('gives the same text for the same content written in another order', () => {
    expect(canonicalJsonOf({ amount: '25.00', currency: 'BRL' })).toBe(
      canonicalJsonOf({ currency: 'BRL', amount: '25.00' }),
    );
  });

  it('keeps the order of the items of a list', () => {
    expect(canonicalJsonOf([3, 1, 2])).toBe('[3,1,2]');
  });

  it('escapes keys and text like json does', () => {
    expect(canonicalJsonOf({ 'a"b': 'line\nbreak' })).toBe(
      '{"a\\"b":"line\\nbreak"}',
    );
  });

  it.each([
    ['text', 'text', '"text"'],
    ['null', null, 'null'],
    ['a boolean', true, 'true'],
    ['a number', 42, '42'],
  ])('writes %s as json', (_description, value, expected) => {
    expect(canonicalJsonOf(value)).toBe(expected);
  });
});
