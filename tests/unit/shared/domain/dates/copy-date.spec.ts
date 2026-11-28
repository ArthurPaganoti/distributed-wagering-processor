import { describe, expect, it } from 'bun:test';
import {
  copyDate,
  copyOptionalDate,
} from '../../../../../src/shared/domain/dates/copy-date.js';

const date = new Date('2026-11-28T10:00:00.000Z');

describe('copyDate', () => {
  it('returns the same moment in another instance', () => {
    const copy = copyDate(date);

    expect(copy).toEqual(date);
    expect(copy).not.toBe(date);
  });

  it('is not changed when the original changes', () => {
    const original = new Date(date.getTime());
    const copy = copyDate(original);

    original.setUTCFullYear(2000);

    expect(copy).toEqual(date);
  });
});

describe('copyOptionalDate', () => {
  it('copies a date', () => {
    const copy = copyOptionalDate(date);

    expect(copy).toEqual(date);
    expect(copy).not.toBe(date);
  });

  it('keeps a missing date missing', () => {
    expect(copyOptionalDate(undefined)).toBeUndefined();
  });
});
