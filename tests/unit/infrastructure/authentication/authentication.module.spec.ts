import { Test } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { AuthenticationModule } from '../../../../infrastructure/authentication/authentication.module.js';
import { DisabledProviderIdentityAdapter } from '../../../../infrastructure/authentication/disabled-provider-identity.adapter.js';
import { AuthenticationDisabledInProductionError } from '../../../../infrastructure/authentication/errors/authentication-disabled-in-production.error.js';
import { ConfigurationModule } from '../../../../infrastructure/configuration/configuration.module.js';
import { ProviderIdentityPort } from '../../../../src/shared/application/ports/provider-identity.port.js';

const moduleEnvironment: Readonly<Record<string, string>> = {
  LOG_LEVEL: 'error',
  AUTH_MODE: 'disabled',
  POSTGRES_HOST: 'localhost',
  POSTGRES_PORT: '5432',
  POSTGRES_USER: 'wagering',
  POSTGRES_PASSWORD: 'wagering',
  POSTGRES_DB: 'wagering',
  AWS_REGION: 'us-east-1',
  AWS_ACCESS_KEY_ID: 'test',
  AWS_SECRET_ACCESS_KEY: 'test',
  WAGER_TRANSACTIONS_QUEUE: 'wager-transactions.fifo',
  WAGER_TRANSACTIONS_DEAD_LETTER_QUEUE: 'wager-transactions-dlq.fifo',
  WAGERING_EVENTS_QUEUE: 'wagering-events.fifo',
};

describe('AuthenticationModule', () => {
  let originalEnvironment: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalEnvironment = { ...process.env };
  });

  afterEach(() => {
    process.env = originalEnvironment;
  });

  it('provides the disabled adapter for the provider identity port outside production', async () => {
    process.env = { ...moduleEnvironment, NODE_ENV: 'development' };

    const testingModule = await Test.createTestingModule({
      imports: [ConfigurationModule, AuthenticationModule],
    })
      .setLogger({ log() {}, error() {}, warn() {} })
      .compile();

    expect(testingModule.get(ProviderIdentityPort)).toBeInstanceOf(
      DisabledProviderIdentityAdapter,
    );
  });

  it('fails to start in production while authentication is disabled', async () => {
    process.env = { ...moduleEnvironment, NODE_ENV: 'production' };

    let compilationError: unknown;

    try {
      await Test.createTestingModule({
        imports: [ConfigurationModule, AuthenticationModule],
      }).compile();
    } catch (error) {
      compilationError = error;
    }

    expect(compilationError).toBeInstanceOf(
      AuthenticationDisabledInProductionError,
    );
  });
});
