import { Global, Module } from '@nestjs/common';
import { ApplicationConfiguration } from './application-configuration.js';

@Global()
@Module({
  providers: [
    {
      provide: ApplicationConfiguration,
      useFactory: () => ApplicationConfiguration.fromEnvironment(process.env),
    },
  ],
  exports: [ApplicationConfiguration],
})
export class ConfigurationModule {}
