import { z } from 'zod';
import {
  type Environment,
  type EnvironmentParseResult,
  networkPort,
  parseEnvironment,
  requiredText,
} from '../environment/environment-validation.js';
import { InvalidConfigurationError } from '../errors/invalid-configuration.error.js';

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
    const result = parseEnvironment(databaseEnvironmentSchema, environment);
    if (!result.success) {
      return result;
    }

    return {
      success: true,
      data: new DatabaseConfiguration(
        result.data.POSTGRES_HOST,
        result.data.POSTGRES_PORT,
        result.data.POSTGRES_USER,
        result.data.POSTGRES_PASSWORD,
        result.data.POSTGRES_DB,
      ),
    };
  }

  static fromEnvironment(environment: Environment): DatabaseConfiguration {
    const result = DatabaseConfiguration.parse(environment);
    if (!result.success) {
      throw new InvalidConfigurationError(result.problems);
    }
    return result.data;
  }
}
