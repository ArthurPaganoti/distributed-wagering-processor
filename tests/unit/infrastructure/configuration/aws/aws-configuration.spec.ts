import { describe, expect, it } from 'bun:test';
import { AwsConfiguration } from '../../../../../infrastructure/configuration/aws/aws-configuration.js';
import { InvalidConfigurationError } from '../../../../../infrastructure/configuration/errors/invalid-configuration.error.js';

const validEnvironment: Readonly<Record<string, string>> = {
  AWS_REGION: 'us-east-1',
  AWS_ENDPOINT_URL: 'http://localhost:4566',
  AWS_ACCESS_KEY_ID: 'test',
  AWS_SECRET_ACCESS_KEY: 'test',
  WAGER_TRANSACTIONS_QUEUE: 'wager-transactions.fifo',
  WAGER_TRANSACTIONS_DEAD_LETTER_QUEUE: 'wager-transactions-dlq.fifo',
  WAGERING_EVENTS_QUEUE: 'wagering-events.fifo',
};

function environmentWith(
  overrides: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  return { ...validEnvironment, ...overrides };
}

function problemsOf(
  environment: Readonly<Record<string, string | undefined>>,
): readonly string[] {
  const result = AwsConfiguration.parse(environment);

  return result.success ? [] : result.problems;
}

describe('AwsConfiguration', () => {
  describe('parse', () => {
    it('maps every variable of a valid environment', () => {
      const result = AwsConfiguration.parse(validEnvironment);

      expect(result.success).toBe(true);

      if (result.success) {
        expect(result.data.region).toBe('us-east-1');
        expect(result.data.endpointUrl).toBe('http://localhost:4566');
        expect(result.data.accessKeyId).toBe('test');
        expect(result.data.secretAccessKey).toBe('test');
        expect(result.data.queues).toEqual({
          wagerTransactions: 'wager-transactions.fifo',
          wagerTransactionsDeadLetter: 'wager-transactions-dlq.fifo',
          wageringEvents: 'wagering-events.fifo',
        });
      }
    });

    it('uses the default consumer settings when they are missing', () => {
      const result = AwsConfiguration.parse(validEnvironment);

      expect(result.success && result.data.consumer).toEqual({
        maximumReceiveCount: 5,
        retryBaseDelaySeconds: 1,
        waitTimeSeconds: 20,
      });
    });

    it('uses the default publisher settings when they are missing', () => {
      const result = AwsConfiguration.parse(validEnvironment);

      expect(result.success && result.data.publisher).toEqual({
        leaseSeconds: 30,
        pollIntervalMilliseconds: 500,
      });
    });

    it('reads the publisher settings', () => {
      const result = AwsConfiguration.parse(
        environmentWith({
          OUTBOX_LEASE_SECONDS: '2',
          OUTBOX_POLL_INTERVAL_MILLISECONDS: '50',
        }),
      );

      expect(result.success && result.data.publisher).toEqual({
        leaseSeconds: 2,
        pollIntervalMilliseconds: 50,
      });
    });

    it.each([
      ['OUTBOX_LEASE_SECONDS', '0'],
      ['OUTBOX_LEASE_SECONDS', '3601'],
      ['OUTBOX_POLL_INTERVAL_MILLISECONDS', '9'],
      ['OUTBOX_POLL_INTERVAL_MILLISECONDS', '60001'],
    ])('rejects %s=%s', (variable, value) => {
      expect(
        AwsConfiguration.parse(environmentWith({ [variable]: value })).success,
      ).toBe(false);
    });

    it('reads the consumer settings', () => {
      const result = AwsConfiguration.parse(
        environmentWith({
          SQS_MAXIMUM_RECEIVE_COUNT: '3',
          SQS_RETRY_BASE_DELAY_SECONDS: '0',
          SQS_WAIT_TIME_SECONDS: '1',
        }),
      );

      expect(result.success && result.data.consumer).toEqual({
        maximumReceiveCount: 3,
        retryBaseDelaySeconds: 0,
        waitTimeSeconds: 1,
      });
    });

    it.each([
      ['SQS_MAXIMUM_RECEIVE_COUNT', '0'],
      ['SQS_MAXIMUM_RECEIVE_COUNT', '1001'],
      ['SQS_MAXIMUM_RECEIVE_COUNT', 'five'],
      ['SQS_RETRY_BASE_DELAY_SECONDS', '-1'],
      ['SQS_RETRY_BASE_DELAY_SECONDS', '901'],
      ['SQS_RETRY_BASE_DELAY_SECONDS', '1.5'],
      ['SQS_WAIT_TIME_SECONDS', '21'],
      ['SQS_WAIT_TIME_SECONDS', '-1'],
    ])('rejects %s=%s', (variable, value) => {
      const result = AwsConfiguration.parse(
        environmentWith({ [variable]: value }),
      );

      expect(result.success).toBe(false);
    });

    it('accepts a missing endpoint url so the real aws endpoint is used', () => {
      const result = AwsConfiguration.parse(
        environmentWith({ AWS_ENDPOINT_URL: undefined }),
      );

      expect(result.success).toBe(true);

      if (result.success) {
        expect(result.data.endpointUrl).toBeUndefined();
      }
    });

    it('ignores variables that belong to other configurations', () => {
      const result = AwsConfiguration.parse(
        environmentWith({ POSTGRES_HOST: 'localhost' }),
      );

      expect(result.success).toBe(true);
    });

    it.each([
      'AWS_REGION',
      'AWS_ACCESS_KEY_ID',
      'AWS_SECRET_ACCESS_KEY',
      'WAGER_TRANSACTIONS_QUEUE',
      'WAGER_TRANSACTIONS_DEAD_LETTER_QUEUE',
      'WAGERING_EVENTS_QUEUE',
    ])('rejects the environment when %s is missing', (variableName) => {
      const problems = problemsOf(
        environmentWith({ [variableName]: undefined }),
      );

      expect(problems).toHaveLength(1);
      expect(problems[0]).toStartWith(`${variableName}:`);
    });

    it.each(['AWS_REGION', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'])(
      'rejects the environment when %s is blank',
      (variableName) => {
        const problems = problemsOf(environmentWith({ [variableName]: '   ' }));

        expect(problems[0]).toStartWith(`${variableName}:`);
      },
    );

    it.each([
      'WAGER_TRANSACTIONS_QUEUE',
      'WAGER_TRANSACTIONS_DEAD_LETTER_QUEUE',
      'WAGERING_EVENTS_QUEUE',
    ])('rejects %s when it is not a fifo queue', (variableName) => {
      const problems = problemsOf(
        environmentWith({ [variableName]: 'standard-queue' }),
      );

      expect(problems[0]).toStartWith(`${variableName}:`);
    });

    it('rejects an endpoint url that is not a valid url', () => {
      const problems = problemsOf(
        environmentWith({ AWS_ENDPOINT_URL: 'localhost-without-scheme' }),
      );

      expect(problems[0]).toStartWith('AWS_ENDPOINT_URL:');
    });
  });

  describe('fromEnvironment', () => {
    it('returns the configuration of a valid environment', () => {
      const configuration = AwsConfiguration.fromEnvironment(validEnvironment);

      expect(configuration).toBeInstanceOf(AwsConfiguration);
      expect(configuration.region).toBe('us-east-1');
    });

    it('throws an invalid configuration error listing the problems', () => {
      expect(() =>
        AwsConfiguration.fromEnvironment(
          environmentWith({ AWS_REGION: undefined }),
        ),
      ).toThrow(InvalidConfigurationError);
    });
  });
});
