import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Test } from '@nestjs/testing';
import { ApplicationConfiguration } from './application-configuration.js';
import { ConfigurationModule } from './configuration.module.js';
import { InvalidConfigurationError } from './invalid-configuration.error.js';

const testEnvironment: Readonly<Record<string, string>> = {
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

describe('ConfigurationModule', () => {
  let originalEnvironment: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalEnvironment = { ...process.env };
  });

  afterEach(() => {
    process.env = originalEnvironment;
  });

  it('provides the configuration read from the process environment', async () => {
    process.env = { ...testEnvironment };

    const testingModule = await Test.createTestingModule({
      imports: [ConfigurationModule],
    }).compile();
    const configuration = testingModule.get(ApplicationConfiguration);

    expect(configuration.database.host).toBe('database-host');
    expect(configuration.database.port).toBe(6543);
    expect(configuration.queue.region).toBe('sa-east-1');
  });

  it('fails to start when the process environment is invalid', async () => {
    process.env = { ...testEnvironment, POSTGRES_HOST: undefined };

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
