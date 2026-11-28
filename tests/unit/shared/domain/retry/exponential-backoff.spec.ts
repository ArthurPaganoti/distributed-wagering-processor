import { describe, expect, it } from 'bun:test';
import { exponentialBackoffDelay } from '../../../../../src/shared/domain/retry/exponential-backoff.js';

const backoff = { initialDelay: 1, maximumDelay: 10 };

describe('exponentialBackoffDelay', () => {
  it('starts at the initial delay on the first attempt', () => {
    expect(exponentialBackoffDelay(backoff, 1)).toBe(1);
  });

  it('doubles the delay at each attempt', () => {
    expect(
      [1, 2, 3, 4].map((attempt) => exponentialBackoffDelay(backoff, attempt)),
    ).toEqual([1, 2, 4, 8]);
  });

  it('never goes beyond the maximum delay', () => {
    expect(exponentialBackoffDelay(backoff, 5)).toBe(10);
    expect(exponentialBackoffDelay(backoff, 2_000)).toBe(10);
  });

  it('treats an attempt before the first as the first', () => {
    expect(exponentialBackoffDelay(backoff, 0)).toBe(1);
  });

  it('stays at zero when the initial delay is zero', () => {
    expect(
      exponentialBackoffDelay({ initialDelay: 0, maximumDelay: 10 }, 4),
    ).toBe(0);
  });
});
