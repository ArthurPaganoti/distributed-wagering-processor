import { Global, Module } from '@nestjs/common';
import { ApplicationConfiguration } from './application/application-configuration.js';
import { AwsConfiguration } from './aws/aws-configuration.js';
import { DatabaseConfiguration } from './database/database-configuration.js';
import type { Environment } from './environment/environment-validation.js';
import { InvalidConfigurationError } from './errors/invalid-configuration.error.js';
import { WorkerConfiguration } from './worker/worker-configuration.js';

export interface LoadedConfiguration {
  readonly application: ApplicationConfiguration;
  readonly database: DatabaseConfiguration;
  readonly aws: AwsConfiguration;
  readonly worker: WorkerConfiguration;
}

export function loadConfiguration(
  environment: Environment,
): LoadedConfiguration {
  const application = ApplicationConfiguration.parse(environment);
  const database = DatabaseConfiguration.parse(environment);
  const aws = AwsConfiguration.parse(environment);
  const worker = WorkerConfiguration.parse(environment);

  const isValid =
    application.success && database.success && aws.success && worker.success;

  if (isValid) {
    return {
      application: application.data,
      database: database.data,
      aws: aws.data,
      worker: worker.data,
    };
  }

  throw new InvalidConfigurationError(
    [application, database, aws, worker].flatMap((result) =>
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
    {
      provide: WorkerConfiguration,
      inject: [loadedConfigurationToken],
      useFactory: (configuration: LoadedConfiguration) => configuration.worker,
    },
  ],
  exports: [
    ApplicationConfiguration,
    DatabaseConfiguration,
    AwsConfiguration,
    WorkerConfiguration,
  ],
})
export class ConfigurationModule {}
