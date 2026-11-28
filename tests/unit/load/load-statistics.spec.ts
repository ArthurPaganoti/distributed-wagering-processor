import { describe, expect, it } from 'bun:test';
import {
  emptyLatencySummary,
  isFailedRequest,
  percentileOf,
  summarizeLatencies,
  summarizePhase,
} from '../../load/load-statistics.js';

const oneToHundred = Array.from({ length: 100 }, (_value, index) => index + 1);

describe('percentileOf', () => {
  it.each([
    [50, 50],
    [95, 95],
    [99, 99],
    [100, 100],
    [1, 1],
  ])(
    'takes the nearest rank for the p%d of one to a hundred',
    (percentile, expected) => {
      expect(percentileOf(oneToHundred, percentile)).toBe(expected);
    },
  );

  it('answers the only value for any percentile of a single value', () => {
    expect(percentileOf([7], 50)).toBe(7);
    expect(percentileOf([7], 99)).toBe(7);
  });

  it('answers zero for no values', () => {
    expect(percentileOf([], 95)).toBe(0);
  });

  it('never goes below the first value for a percentile of zero', () => {
    expect(percentileOf([3, 4, 5], 0)).toBe(3);
  });
});

describe('summarizeLatencies', () => {
  it('summarizes the values in any order', () => {
    const shuffled = oneToHundred.toReversed();

    expect(summarizeLatencies(shuffled)).toEqual({
      count: 100,
      p50: 50,
      p95: 95,
      p99: 99,
      maximum: 100,
      mean: 50.5,
    });
  });

  it('answers the empty summary for no values', () => {
    expect(summarizeLatencies([])).toEqual(emptyLatencySummary);
  });
});

describe('isFailedRequest', () => {
  it.each([
    [0, true],
    [500, true],
    [503, true],
    [200, false],
    [202, false],
    [409, false],
    [422, false],
  ])('treats status %d as failed: %p', (status, failed) => {
    expect(isFailedRequest(status)).toBe(failed);
  });
});

describe('summarizePhase', () => {
  it('counts the requests, the throughput, each status, the replays and the error rate', () => {
    const summary = summarizePhase(
      'Mixed',
      [
        { status: 200, latencyMilliseconds: 10, idempotentReplay: false },
        { status: 200, latencyMilliseconds: 20, idempotentReplay: true },
        { status: 422, latencyMilliseconds: 30, idempotentReplay: false },
        { status: 503, latencyMilliseconds: 40, idempotentReplay: false },
      ],
      2_000,
    );

    expect(summary).toEqual({
      name: 'Mixed',
      requests: 4,
      durationSeconds: 2,
      throughputPerSecond: 2,
      latency: { count: 4, p50: 20, p95: 40, p99: 40, maximum: 40, mean: 25 },
      statusCounts: { '200': 2, '422': 1, '503': 1 },
      idempotentReplays: 1,
      errorRate: 0.25,
    });
  });

  it('answers zeros for a phase without requests or without time', () => {
    const summary = summarizePhase('Empty', [], 0);

    expect(summary.throughputPerSecond).toBe(0);
    expect(summary.errorRate).toBe(0);
    expect(summary.latency).toEqual(emptyLatencySummary);
  });
});
