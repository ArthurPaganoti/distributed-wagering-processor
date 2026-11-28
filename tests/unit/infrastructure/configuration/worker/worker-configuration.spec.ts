import { describe, expect, it } from 'bun:test';
import { InvalidConfigurationError } from '../../../../../infrastructure/configuration/errors/invalid-configuration.error.js';
import { WorkerConfiguration } from '../../../../../infrastructure/configuration/worker/worker-configuration.js';

function problemsOf(
  environment: Readonly<Record<string, string | undefined>>,
): readonly string[] {
  const result = WorkerConfiguration.parse(environment);

  return result.success ? [] : result.problems;
}

describe('WorkerConfiguration', () => {
  describe('parse', () => {
    it('uses the default of every setting when none is given', () => {
      const result = WorkerConfiguration.parse({});

      expect(result.success).toBe(true);

      if (result.success) {
        expect(result.data.http).toEqual({ port: 3001 });
        expect(result.data.publisher).toEqual({
          batchSize: 100,
          leaseSeconds: 30,
          pollIntervalMilliseconds: 500,
        });
        expect(result.data.pendingReferences).toEqual({
          maximumAttempts: 10,
          initialDelayMilliseconds: 1_000,
          maximumDelayMilliseconds: 300_000,
          leaseSeconds: 30,
          pollIntervalMilliseconds: 500,
        });
      }
    });

    it('reads every setting', () => {
      const result = WorkerConfiguration.parse({
        OUTBOX_BATCH_SIZE: '40',
        OUTBOX_LEASE_SECONDS: '2',
        OUTBOX_POLL_INTERVAL_MILLISECONDS: '50',
        PENDING_REFERENCE_MAXIMUM_ATTEMPTS: '4',
        PENDING_REFERENCE_INITIAL_DELAY_MILLISECONDS: '100',
        PENDING_REFERENCE_MAXIMUM_DELAY_MILLISECONDS: '400',
        PENDING_REFERENCE_LEASE_SECONDS: '3',
        PENDING_REFERENCE_POLL_INTERVAL_MILLISECONDS: '60',
        WORKER_PORT: '4001',
      });

      expect(result.success && result.data.http).toEqual({ port: 4001 });

      expect(result.success && result.data.publisher).toEqual({
        batchSize: 40,
        leaseSeconds: 2,
        pollIntervalMilliseconds: 50,
      });
      expect(result.success && result.data.pendingReferences).toEqual({
        maximumAttempts: 4,
        initialDelayMilliseconds: 100,
        maximumDelayMilliseconds: 400,
        leaseSeconds: 3,
        pollIntervalMilliseconds: 60,
      });
    });

    it('accepts a maximum delay equal to the initial delay', () => {
      expect(
        WorkerConfiguration.parse({
          PENDING_REFERENCE_INITIAL_DELAY_MILLISECONDS: '500',
          PENDING_REFERENCE_MAXIMUM_DELAY_MILLISECONDS: '500',
        }).success,
      ).toBe(true);
    });

    it.each([
      ['WORKER_PORT', '0'],
      ['WORKER_PORT', '65536'],
      ['WORKER_PORT', 'not-a-number'],
      ['OUTBOX_BATCH_SIZE', '0'],
      ['OUTBOX_BATCH_SIZE', '1001'],
      ['OUTBOX_LEASE_SECONDS', '0'],
      ['OUTBOX_LEASE_SECONDS', '3601'],
      ['OUTBOX_LEASE_SECONDS', 'not-a-number'],
      ['OUTBOX_POLL_INTERVAL_MILLISECONDS', '9'],
      ['OUTBOX_POLL_INTERVAL_MILLISECONDS', '60001'],
      ['PENDING_REFERENCE_MAXIMUM_ATTEMPTS', '0'],
      ['PENDING_REFERENCE_MAXIMUM_ATTEMPTS', '1001'],
      ['PENDING_REFERENCE_MAXIMUM_ATTEMPTS', '1.5'],
      ['PENDING_REFERENCE_INITIAL_DELAY_MILLISECONDS', '9'],
      ['PENDING_REFERENCE_INITIAL_DELAY_MILLISECONDS', '3600001'],
      ['PENDING_REFERENCE_MAXIMUM_DELAY_MILLISECONDS', '86400001'],
      ['PENDING_REFERENCE_LEASE_SECONDS', '0'],
      ['PENDING_REFERENCE_LEASE_SECONDS', '3601'],
      ['PENDING_REFERENCE_POLL_INTERVAL_MILLISECONDS', '9'],
      ['PENDING_REFERENCE_POLL_INTERVAL_MILLISECONDS', '60001'],
    ])('rejects %s=%s and names the variable', (variable, value) => {
      const problems = problemsOf({ [variable]: value });

      expect(problems).toHaveLength(1);
      expect(problems[0]).toStartWith(`${variable}:`);
    });

    it('rejects a maximum delay shorter than the initial delay', () => {
      expect(
        problemsOf({
          PENDING_REFERENCE_INITIAL_DELAY_MILLISECONDS: '1000',
          PENDING_REFERENCE_MAXIMUM_DELAY_MILLISECONDS: '999',
        }),
      ).toEqual([
        'PENDING_REFERENCE_MAXIMUM_DELAY_MILLISECONDS: must not be shorter than PENDING_REFERENCE_INITIAL_DELAY_MILLISECONDS',
      ]);
    });
  });

  describe('fromEnvironment', () => {
    it('returns the configuration of a valid environment', () => {
      expect(
        WorkerConfiguration.fromEnvironment({
          PENDING_REFERENCE_MAXIMUM_ATTEMPTS: '3',
        }).pendingReferences.maximumAttempts,
      ).toBe(3);
    });

    it('throws with every problem of an invalid environment', () => {
      expect(() =>
        WorkerConfiguration.fromEnvironment({
          OUTBOX_LEASE_SECONDS: '0',
          PENDING_REFERENCE_LEASE_SECONDS: '0',
        }),
      ).toThrow(InvalidConfigurationError);
    });
  });
});
