import { z } from 'zod';
import {
  configurationOrThrow,
  type Environment,
  type EnvironmentParseResult,
  mapEnvironment,
  networkPort,
} from '../environment/environment-validation.js';

const defaultHttpPort = 3000;

const applicationEnvironmentSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  PORT: networkPort.default(defaultHttpPort),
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
    return mapEnvironment(
      applicationEnvironmentSchema,
      environment,
      (parsed) =>
        new ApplicationConfiguration(
          parsed.NODE_ENV,
          parsed.LOG_LEVEL,
          parsed.AUTH_MODE,
          { port: parsed.PORT },
        ),
    );
  }

  static fromEnvironment(environment: Environment): ApplicationConfiguration {
    return configurationOrThrow(ApplicationConfiguration.parse(environment));
  }

  isProduction(): boolean {
    return this.nodeEnvironment === 'production';
  }
}
