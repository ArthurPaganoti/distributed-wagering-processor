import { describe, expect, it } from 'bun:test';
import { ApplicationConfiguration } from './application-configuration.js';
import { InvalidConfigurationError } from './invalid-configuration.error.js';

const validEnvironment: Readonly<Record<string, string>> = {
  NODE_ENV: 'development',
  PORT: '3000',
  LOG_LEVEL: 'info',
  AUTH_MODE: 'disabled',
  POSTGRES_HOST: 'localhost',
  POSTGRES_PORT: '5432',
  POSTGRES_USER: 'wagering',
  POSTGRES_PASSWORD: 'wagering',
  POSTGRES_DB: 'wagering',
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

function captureConfigurationError(
  environment: Readonly<Record<string, string | undefined>>,
): InvalidConfigurationError {
  try {
    ApplicationConfiguration.fromEnvironment(environment);
  } catch (error) {
    if (error instanceof InvalidConfigurationError) {
      return error;
    }
    throw error;
  }
  throw new Error('Expected configuration to be rejected');
}

describe('ApplicationConfiguration', () => {
  describe('fromEnvironment', () => {
    it('maps every variable of a valid environment', () => {
      const configuration =
        ApplicationConfiguration.fromEnvironment(validEnvironment);

      expect(configuration.nodeEnvironment).toBe('development');
      expect(configuration.logLevel).toBe('info');
      expect(configuration.authenticationMode).toBe('disabled');
      expect(configuration.http).toEqual({ port: 3000 });
      expect(configuration.database).toEqual({
        host: 'localhost',
        port: 5432,
        username: 'wagering',
        password: 'wagering',
        databaseName: 'wagering',
      });
      expect(configuration.queue).toEqual({
        region: 'us-east-1',
        endpointUrl: 'http://localhost:4566',
        accessKeyId: 'test',
        secretAccessKey: 'test',
        wagerTransactionsQueueName: 'wager-transactions.fifo',
        wagerTransactionsDeadLetterQueueName: 'wager-transactions-dlq.fifo',
        wageringEventsQueueName: 'wagering-events.fifo',
      });
    });

    it('applies defaults when optional variables are missing', () => {
      const configuration = ApplicationConfiguration.fromEnvironment(
        environmentWith({
          NODE_ENV: undefined,
          PORT: undefined,
          LOG_LEVEL: undefined,
        }),
      );

      expect(configuration.nodeEnvironment).toBe('development');
      expect(configuration.http.port).toBe(3000);
      expect(configuration.logLevel).toBe('info');
    });

    it('accepts a missing endpoint url so the real aws endpoint is used', () => {
      const configuration = ApplicationConfiguration.fromEnvironment(
        environmentWith({ AWS_ENDPOINT_URL: undefined }),
      );

      expect(configuration.queue.endpointUrl).toBeUndefined();
    });

    it('ignores variables that are not part of the configuration', () => {
      const configuration = ApplicationConfiguration.fromEnvironment(
        environmentWith({ UNRELATED_VARIABLE: 'value' }),
      );

      expect(configuration).toBeInstanceOf(ApplicationConfiguration);
    });

    it.each([
      'AUTH_MODE',
      'POSTGRES_HOST',
      'POSTGRES_PORT',
      'POSTGRES_USER',
      'POSTGRES_PASSWORD',
      'POSTGRES_DB',
      'AWS_REGION',
      'AWS_ACCESS_KEY_ID',
      'AWS_SECRET_ACCESS_KEY',
      'WAGER_TRANSACTIONS_QUEUE',
      'WAGER_TRANSACTIONS_DEAD_LETTER_QUEUE',
      'WAGERING_EVENTS_QUEUE',
    ])('rejects the environment when %s is missing', (variableName) => {
      const error = captureConfigurationError(
        environmentWith({ [variableName]: undefined }),
      );

      expect(error.problems).toHaveLength(1);
      expect(error.problems[0]).toStartWith(`${variableName}:`);
    });

    it.each([
      'POSTGRES_HOST',
      'POSTGRES_USER',
      'POSTGRES_PASSWORD',
      'AWS_REGION',
    ])('rejects the environment when %s is blank', (variableName) => {
      const error = captureConfigurationError(
        environmentWith({ [variableName]: '   ' }),
      );

      expect(error.problems[0]).toStartWith(`${variableName}:`);
    });

    it.each(['0', '65536', 'not-a-number', '3000.5', '-1'])(
      'rejects the port value %s',
      (portValue) => {
        const error = captureConfigurationError(
          environmentWith({ PORT: portValue, POSTGRES_PORT: portValue }),
        );

        expect(error.problems).toHaveLength(2);
        expect(error.problems[0]).toStartWith('PORT:');
        expect(error.problems[1]).toStartWith('POSTGRES_PORT:');
      },
    );

    it.each([
      ['NODE_ENV', 'staging'],
      ['LOG_LEVEL', 'verbose'],
      ['AUTH_MODE', 'keycloak'],
    ])('rejects %s with the unsupported value %s', (variableName, value) => {
      const error = captureConfigurationError(
        environmentWith({ [variableName]: value }),
      );

      expect(error.problems[0]).toStartWith(`${variableName}:`);
    });

    it.each([
      'WAGER_TRANSACTIONS_QUEUE',
      'WAGER_TRANSACTIONS_DEAD_LETTER_QUEUE',
      'WAGERING_EVENTS_QUEUE',
    ])('rejects %s when it is not a fifo queue', (variableName) => {
      const error = captureConfigurationError(
        environmentWith({ [variableName]: 'standard-queue' }),
      );

      expect(error.problems[0]).toStartWith(`${variableName}:`);
    });

    it('rejects an endpoint url that is not a valid url', () => {
      const error = captureConfigurationError(
        environmentWith({ AWS_ENDPOINT_URL: 'localhost-without-scheme' }),
      );

      expect(error.problems[0]).toStartWith('AWS_ENDPOINT_URL:');
    });

    it('reports every problem at once', () => {
      const error = captureConfigurationError(
        environmentWith({
          POSTGRES_HOST: undefined,
          PORT: 'not-a-number',
          LOG_LEVEL: 'verbose',
        }),
      );

      expect(error.problems).toHaveLength(3);
      expect(error.message).toContain('POSTGRES_HOST');
      expect(error.message).toContain('PORT');
      expect(error.message).toContain('LOG_LEVEL');
    });
  });

  describe('isProduction', () => {
    it('returns true when the node environment is production', () => {
      const configuration = ApplicationConfiguration.fromEnvironment(
        environmentWith({ NODE_ENV: 'production' }),
      );

      expect(configuration.isProduction()).toBe(true);
    });

    it.each(['development', 'test'])(
      'returns false when the node environment is %s',
      (nodeEnvironment) => {
        const configuration = ApplicationConfiguration.fromEnvironment(
          environmentWith({ NODE_ENV: nodeEnvironment }),
        );

        expect(configuration.isProduction()).toBe(false);
      },
    );
  });
});
