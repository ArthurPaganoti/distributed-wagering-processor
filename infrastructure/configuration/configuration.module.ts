import { Global, Module } from '@nestjs/common';
import { ApplicationConfiguration } from './application/application-configuration.js';
import { AwsConfiguration } from './aws/aws-configuration.js';
import { DatabaseConfiguration } from './database/database-configuration.js';
import type { Environment } from './environment/environment-validation.js';
import { InvalidConfigurationError } from './errors/invalid-configuration.error.js';

export interface LoadedConfiguration {
  readonly application: ApplicationConfiguration;
  readonly database: DatabaseConfiguration;
  readonly aws: AwsConfiguration;
}

export function loadConfiguration(
  environment: Environment,
): LoadedConfiguration {
  const application = ApplicationConfiguration.parse(environment);
  const database = DatabaseConfiguration.parse(environment);
  const aws = AwsConfiguration.parse(environment);

  const isValid = application.success && database.success && aws.success;

  if (isValid) {
    return {
      application: application.data,
      database: database.data,
      aws: aws.data,
    };
  }

  throw new InvalidConfigurationError(
    [application, database, aws].flatMap((result) =>
      result.success ? [] : result.problems,
    ),
  );
}

const loadedConfigurationToken = Symbol('LoadedConfiguration');

@Global()
@Module({
  providers: [
    {
      provide: loadedConfigurationToken,
      useFactory: () => loadConfiguration(process.env),
    },
    {
      provide: ApplicationConfiguration,
      inject: [loadedConfigurationToken],
      useFactory: (configuration: LoadedConfiguration) =>
        configuration.application,
    },
    {
      provide: DatabaseConfiguration,
      inject: [loadedConfigurationToken],
      useFactory: (configuration: LoadedConfiguration) =>
        configuration.database,
    },
    {
      provide: AwsConfiguration,
      inject: [loadedConfigurationToken],
      useFactory: (configuration: LoadedConfiguration) => configuration.aws,
    },
  ],
  exports: [ApplicationConfiguration, DatabaseConfiguration, AwsConfiguration],
})
export class ConfigurationModule {}
