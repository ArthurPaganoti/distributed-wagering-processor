import { z } from 'zod';
import {
  configurationOrThrow,
  type Environment,
  type EnvironmentParseResult,
  mapEnvironment,
  networkPort,
  requiredText,
} from '../environment/environment-validation.js';

const databaseEnvironmentSchema = z.object({
  POSTGRES_HOST: requiredText,
  POSTGRES_PORT: networkPort,
  POSTGRES_USER: requiredText,
  POSTGRES_PASSWORD: requiredText,
  POSTGRES_DB: requiredText,
});

export class DatabaseConfiguration {
  private constructor(
    readonly host: string,
    readonly port: number,
    readonly username: string,
    readonly password: string,
    readonly databaseName: string,
  ) {}

  static parse(
    environment: Environment,
  ): EnvironmentParseResult<DatabaseConfiguration> {
    return mapEnvironment(
      databaseEnvironmentSchema,
      environment,
      (parsed) =>
        new DatabaseConfiguration(
          parsed.POSTGRES_HOST,
          parsed.POSTGRES_PORT,
          parsed.POSTGRES_USER,
          parsed.POSTGRES_PASSWORD,
          parsed.POSTGRES_DB,
        ),
    );
  }

  static fromEnvironment(environment: Environment): DatabaseConfiguration {
    return configurationOrThrow(DatabaseConfiguration.parse(environment));
  }
}
