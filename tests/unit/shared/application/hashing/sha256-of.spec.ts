import { describe, expect, it } from 'bun:test';
import { sha256Of } from '../../../../../src/shared/application/hashing/sha256-of.js';

describe('sha256Of', () => {
  it('returns the sha-256 of the text in lowercase hexadecimal', () => {
    expect(sha256Of('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('reads the text as utf-8', () => {
    expect(sha256Of('ção')).toBe(
      new Bun.CryptoHasher('sha256').update('ção', 'utf8').digest('hex'),
    );
  });
});
