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
        expect(result.data.publisher).toEqual({
          leaseSeconds: 30,
          pollIntervalMilliseconds: 500,
        });
      }
    });

    it('reads every setting', () => {
      const result = WorkerConfiguration.parse({
        OUTBOX_LEASE_SECONDS: '2',
        OUTBOX_POLL_INTERVAL_MILLISECONDS: '50',
      });

      expect(result.success && result.data.publisher).toEqual({
        leaseSeconds: 2,
        pollIntervalMilliseconds: 50,
      });
    });

    it.each([
      ['OUTBOX_LEASE_SECONDS', '0'],
      ['OUTBOX_LEASE_SECONDS', '3601'],
      ['OUTBOX_LEASE_SECONDS', 'not-a-number'],
      ['OUTBOX_POLL_INTERVAL_MILLISECONDS', '9'],
      ['OUTBOX_POLL_INTERVAL_MILLISECONDS', '60001'],
    ])('rejects %s=%s and names the variable', (variable, value) => {
      const problems = problemsOf({ [variable]: value });

      expect(problems).toHaveLength(1);
      expect(problems[0]).toStartWith(`${variable}:`);
    });
  });

  describe('fromEnvironment', () => {
    it('returns the configuration of a valid environment', () => {
      expect(
        WorkerConfiguration.fromEnvironment({
          OUTBOX_LEASE_SECONDS: '3',
        }).publisher.leaseSeconds,
      ).toBe(3);
    });

    it('throws with every problem of an invalid environment', () => {
      expect(() =>
        WorkerConfiguration.fromEnvironment({
          OUTBOX_LEASE_SECONDS: '0',
          OUTBOX_POLL_INTERVAL_MILLISECONDS: '0',
        }),
      ).toThrow(InvalidConfigurationError);
    });
  });
});
