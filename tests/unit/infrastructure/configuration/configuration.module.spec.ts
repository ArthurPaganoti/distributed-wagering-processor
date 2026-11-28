import { Test } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ApplicationConfiguration } from '../../../../infrastructure/configuration/application/application-configuration.js';
import { AwsConfiguration } from '../../../../infrastructure/configuration/aws/aws-configuration.js';
import {
  ConfigurationModule,
  loadConfiguration,
} from '../../../../infrastructure/configuration/configuration.module.js';
import { DatabaseConfiguration } from '../../../../infrastructure/configuration/database/database-configuration.js';
import { InvalidConfigurationError } from '../../../../infrastructure/configuration/errors/invalid-configuration.error.js';
import { WorkerConfiguration } from '../../../../infrastructure/configuration/worker/worker-configuration.js';

const validEnvironment: Readonly<Record<string, string>> = {
  NODE_ENV: 'test',
  AUTH_MODE: 'disabled',
  POSTGRES_HOST: 'database-host',
  POSTGRES_PORT: '6543',
  POSTGRES_USER: 'module-user',
  POSTGRES_PASSWORD: 'module-password',
  POSTGRES_DB: 'module-database',
  AWS_REGION: 'sa-east-1',
  AWS_ACCESS_KEY_ID: 'module-key',
  AWS_SECRET_ACCESS_KEY: 'module-secret',
  WAGER_TRANSACTIONS_QUEUE: 'module-transactions.fifo',
  WAGER_TRANSACTIONS_DEAD_LETTER_QUEUE: 'module-transactions-dlq.fifo',
  WAGERING_EVENTS_QUEUE: 'module-events.fifo',
};

function captureConfigurationError(
  environment: Readonly<Record<string, string | undefined>>,
): InvalidConfigurationError {
  try {
    loadConfiguration(environment);
  } catch (error) {
    if (error instanceof InvalidConfigurationError) {
      return error;
    }

    throw error;
  }

  throw new Error('Expected configuration to be rejected');
}

describe('loadConfiguration', () => {
  it('loads the application, database, aws and worker configurations together', () => {
    const configuration = loadConfiguration({
      ...validEnvironment,
      PENDING_REFERENCE_MAXIMUM_ATTEMPTS: '7',
    });

    expect(configuration.application.nodeEnvironment).toBe('test');
    expect(configuration.database.host).toBe('database-host');
    expect(configuration.aws.region).toBe('sa-east-1');
    expect(configuration.worker.pendingReferences.maximumAttempts).toBe(7);
  });

  it('reports the problems of every configuration at once', () => {
    const error = captureConfigurationError({
      ...validEnvironment,
      AUTH_MODE: undefined,
      POSTGRES_HOST: undefined,
      AWS_REGION: undefined,
      OUTBOX_LEASE_SECONDS: '0',
    });

    expect(error.problems).toHaveLength(4);
    expect(error.problems[0]).toStartWith('AUTH_MODE:');
    expect(error.problems[1]).toStartWith('POSTGRES_HOST:');
    expect(error.problems[2]).toStartWith('AWS_REGION:');
    expect(error.problems[3]).toStartWith('OUTBOX_LEASE_SECONDS:');
  });

  it.each([
    ['application', 'AUTH_MODE', undefined],
    ['database', 'POSTGRES_HOST', undefined],
    ['aws', 'AWS_REGION', undefined],
    ['worker', 'PENDING_REFERENCE_MAXIMUM_ATTEMPTS', '0'],
  ])(
    'rejects the environment when only the %s configuration is invalid',
    (_configurationName, variableName, value) => {
      const error = captureConfigurationError({
        ...validEnvironment,
        [variableName]: value,
      });

      expect(error.problems).toHaveLength(1);
      expect(error.problems[0]).toStartWith(`${variableName}:`);
    },
  );
});

describe('ConfigurationModule', () => {
  let originalEnvironment: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalEnvironment = { ...process.env };
  });

  afterEach(() => {
    process.env = originalEnvironment;
  });

  it('provides each configuration read from the process environment', async () => {
    process.env = { ...validEnvironment };

    const testingModule = await Test.createTestingModule({
      imports: [ConfigurationModule],
    }).compile();

    expect(testingModule.get(ApplicationConfiguration).nodeEnvironment).toBe(
      'test',
    );
    expect(testingModule.get(DatabaseConfiguration).port).toBe(6543);
    expect(testingModule.get(AwsConfiguration).queues.wageringEvents).toBe(
      'module-events.fifo',
    );
    expect(testingModule.get(WorkerConfiguration).publisher.leaseSeconds).toBe(
      30,
    );
  });

  it('fails to start when the process environment is invalid', async () => {
    process.env = { ...validEnvironment, POSTGRES_HOST: undefined };

    let compilationError: unknown;

    try {
      await Test.createTestingModule({
        imports: [ConfigurationModule],
      }).compile();
    } catch (error) {
      compilationError = error;
    }

    expect(compilationError).toBeInstanceOf(InvalidConfigurationError);
  });
});
