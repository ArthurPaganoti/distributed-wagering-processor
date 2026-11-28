import { Global, Logger, Module } from '@nestjs/common';
import { ProviderIdentityPort } from '../../src/shared/application/ports/provider-identity.port.js';
import { ApplicationConfiguration } from '../configuration/application/application-configuration.js';
import { createProviderIdentityAdapter } from './create-provider-identity-adapter.js';

@Global()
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
