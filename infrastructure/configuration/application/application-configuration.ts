import { z } from 'zod';
import {
  type Environment,
  type EnvironmentParseResult,
  networkPort,
  parseEnvironment,
} from '../environment/environment-validation.js';
import { InvalidConfigurationError } from '../errors/invalid-configuration.error.js';

const applicationEnvironmentSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  PORT: networkPort.default(3000),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace'])
    .default('info'),
  AUTH_MODE: z.enum(['disabled']),
});

type ApplicationEnvironment = z.infer<typeof applicationEnvironmentSchema>;

export class ApplicationConfiguration {
  private constructor(
    readonly nodeEnvironment: ApplicationEnvironment['NODE_ENV'],
    readonly logLevel: ApplicationEnvironment['LOG_LEVEL'],
    readonly authenticationMode: ApplicationEnvironment['AUTH_MODE'],
    readonly http: { readonly port: number },
  ) {}

  static parse(
    environment: Environment,
  ): EnvironmentParseResult<ApplicationConfiguration> {
    const result = parseEnvironment(applicationEnvironmentSchema, environment);
    if (!result.success) {
      return result;
    }

    return {
      success: true,
      data: new ApplicationConfiguration(
        result.data.NODE_ENV,
        result.data.LOG_LEVEL,
        result.data.AUTH_MODE,
        { port: result.data.PORT },
      ),
    };
  }

  static fromEnvironment(environment: Environment): ApplicationConfiguration {
    const result = ApplicationConfiguration.parse(environment);
    if (!result.success) {
      throw new InvalidConfigurationError(result.problems);
    }
    return result.data;
  }

  isProduction(): boolean {
    return this.nodeEnvironment === 'production';
  }
}
