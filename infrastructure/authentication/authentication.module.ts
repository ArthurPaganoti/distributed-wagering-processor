import { Logger, Module } from '@nestjs/common';
import { ProviderIdentityPort } from '../../src/core/application/ports/provider-identity.port.js';
import { ApplicationConfiguration } from '../configuration/application/application-configuration.js';
import { createProviderIdentityAdapter } from './create-provider-identity-adapter.js';

@Module({
  providers: [
    {
      provide: ProviderIdentityPort,
      inject: [ApplicationConfiguration],
      useFactory: (configuration: ApplicationConfiguration) =>
        createProviderIdentityAdapter(configuration, new Logger()),
    },
  ],
  exports: [ProviderIdentityPort],
})
export class AuthenticationModule {}
