import type { LoggerService } from '@nestjs/common';
import { describe, expect, it } from 'bun:test';
import { createProviderIdentityAdapter } from '../../../../infrastructure/authentication/create-provider-identity-adapter.js';
import { DisabledProviderIdentityAdapter } from '../../../../infrastructure/authentication/disabled-provider-identity.adapter.js';
import { AuthenticationDisabledInProductionError } from '../../../../infrastructure/authentication/errors/authentication-disabled-in-production.error.js';
import { ApplicationConfiguration } from '../../../../infrastructure/configuration/application/application-configuration.js';

function configurationFor(nodeEnvironment: string): ApplicationConfiguration {
  return ApplicationConfiguration.fromEnvironment({
    NODE_ENV: nodeEnvironment,
    AUTH_MODE: 'disabled',
  });
}

class RecordingLogger implements LoggerService {
  readonly warnings: string[] = [];

  log(): void {}

  error(): void {}

  warn(message: string): void {
    this.warnings.push(message);
  }
}

describe('createProviderIdentityAdapter', () => {
  it.each(['development', 'test'])(
    'returns the disabled adapter when the node environment is %s',
    (nodeEnvironment) => {
      const adapter = createProviderIdentityAdapter(
        configurationFor(nodeEnvironment),
        new RecordingLogger(),
      );

      expect(adapter).toBeInstanceOf(DisabledProviderIdentityAdapter);
    },
  );

  it('warns that authentication is disabled', () => {
    const logger = new RecordingLogger();

    createProviderIdentityAdapter(configurationFor('development'), logger);

    expect(logger.warnings).toEqual([
      'Authentication is disabled: every request is treated as a trusted caller',
    ]);
  });

  it('refuses to disable authentication in production', () => {
    expect(() =>
      createProviderIdentityAdapter(
        configurationFor('production'),
        new RecordingLogger(),
      ),
    ).toThrow(AuthenticationDisabledInProductionError);
  });

  it('does not warn when it refuses to start', () => {
    const logger = new RecordingLogger();

    expect(() =>
      createProviderIdentityAdapter(configurationFor('production'), logger),
    ).toThrow();
    expect(logger.warnings).toHaveLength(0);
  });
});
