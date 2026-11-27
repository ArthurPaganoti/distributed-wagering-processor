import type { LoggerService } from '@nestjs/common';
import type { ProviderIdentityPort } from '../../src/core/application/ports/provider-identity.port.js';
import type { ApplicationConfiguration } from '../configuration/application/application-configuration.js';
import { AuthenticationDisabledInProductionError } from './errors/authentication-disabled-in-production.error.js';
import { DisabledProviderIdentityAdapter } from './disabled-provider-identity.adapter.js';

export function createProviderIdentityAdapter(
  configuration: ApplicationConfiguration,
  logger: LoggerService,
): ProviderIdentityPort {
  if (configuration.isProduction()) {
    throw new AuthenticationDisabledInProductionError();
  }

  logger.warn(
    'Authentication is disabled: every request is treated as a trusted caller',
    'Authentication',
  );
  return new DisabledProviderIdentityAdapter();
}
