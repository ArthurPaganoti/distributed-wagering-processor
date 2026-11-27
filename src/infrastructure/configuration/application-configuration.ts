import { z } from 'zod';
import { InvalidConfigurationError } from './invalid-configuration.error.js';

const requiredText = z.string().trim().min(1);

const networkPort = z.coerce.number().int().min(1).max(65535);

const environmentSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  PORT: networkPort.default(3000),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace'])
    .default('info'),
  AUTH_MODE: z.enum(['disabled']),
  POSTGRES_HOST: requiredText,
  POSTGRES_PORT: networkPort,
  POSTGRES_USER: requiredText,
  POSTGRES_PASSWORD: requiredText,
  POSTGRES_DB: requiredText,
  AWS_REGION: requiredText,
  AWS_ENDPOINT_URL: z.url().optional(),
  AWS_ACCESS_KEY_ID: requiredText,
  AWS_SECRET_ACCESS_KEY: requiredText,
  WAGER_TRANSACTIONS_QUEUE: requiredText.endsWith('.fifo'),
  WAGER_TRANSACTIONS_DEAD_LETTER_QUEUE: requiredText.endsWith('.fifo'),
  WAGERING_EVENTS_QUEUE: requiredText.endsWith('.fifo'),
});

type Environment = z.infer<typeof environmentSchema>;

export class ApplicationConfiguration {
  private constructor(
    readonly nodeEnvironment: Environment['NODE_ENV'],
    readonly logLevel: Environment['LOG_LEVEL'],
    readonly authenticationMode: Environment['AUTH_MODE'],
    readonly http: { readonly port: number },
    readonly database: {
      readonly host: string;
      readonly port: number;
      readonly username: string;
      readonly password: string;
      readonly databaseName: string;
    },
    readonly queue: {
      readonly region: string;
      readonly endpointUrl: string | undefined;
      readonly accessKeyId: string;
      readonly secretAccessKey: string;
      readonly wagerTransactionsQueueName: string;
      readonly wagerTransactionsDeadLetterQueueName: string;
      readonly wageringEventsQueueName: string;
    },
  ) {}

  static fromEnvironment(
    environment: Readonly<Record<string, string | undefined>>,
  ): ApplicationConfiguration {
    const result = environmentSchema.safeParse(environment);

    if (!result.success) {
      const problems = result.error.issues.map(
        (issue) => `${issue.path.join('.')}: ${issue.message}`,
      );
      throw new InvalidConfigurationError(problems);
    }

    const variables = result.data;

    return new ApplicationConfiguration(
      variables.NODE_ENV,
      variables.LOG_LEVEL,
      variables.AUTH_MODE,
      { port: variables.PORT },
      {
        host: variables.POSTGRES_HOST,
        port: variables.POSTGRES_PORT,
        username: variables.POSTGRES_USER,
        password: variables.POSTGRES_PASSWORD,
        databaseName: variables.POSTGRES_DB,
      },
      {
        region: variables.AWS_REGION,
        endpointUrl: variables.AWS_ENDPOINT_URL,
        accessKeyId: variables.AWS_ACCESS_KEY_ID,
        secretAccessKey: variables.AWS_SECRET_ACCESS_KEY,
        wagerTransactionsQueueName: variables.WAGER_TRANSACTIONS_QUEUE,
        wagerTransactionsDeadLetterQueueName:
          variables.WAGER_TRANSACTIONS_DEAD_LETTER_QUEUE,
        wageringEventsQueueName: variables.WAGERING_EVENTS_QUEUE,
      },
    );
  }

  isProduction(): boolean {
    return this.nodeEnvironment === 'production';
  }
}
