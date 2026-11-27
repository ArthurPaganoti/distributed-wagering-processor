import { z } from 'zod';
import {
  type Environment,
  type EnvironmentParseResult,
  parseEnvironment,
  requiredText,
} from '../environment/environment-validation.js';
import { InvalidConfigurationError } from '../errors/invalid-configuration.error.js';

const fifoQueueName = requiredText.endsWith('.fifo');

const awsEnvironmentSchema = z.object({
  AWS_REGION: requiredText,
  AWS_ENDPOINT_URL: z.url().optional(),
  AWS_ACCESS_KEY_ID: requiredText,
  AWS_SECRET_ACCESS_KEY: requiredText,
  WAGER_TRANSACTIONS_QUEUE: fifoQueueName,
  WAGER_TRANSACTIONS_DEAD_LETTER_QUEUE: fifoQueueName,
  WAGERING_EVENTS_QUEUE: fifoQueueName,
});

export class AwsConfiguration {
  private constructor(
    readonly region: string,
    readonly endpointUrl: string | undefined,
    readonly accessKeyId: string,
    readonly secretAccessKey: string,
    readonly queues: {
      readonly wagerTransactions: string;
      readonly wagerTransactionsDeadLetter: string;
      readonly wageringEvents: string;
    },
  ) {}

  static parse(
    environment: Environment,
  ): EnvironmentParseResult<AwsConfiguration> {
    const result = parseEnvironment(awsEnvironmentSchema, environment);
    if (!result.success) {
      return result;
    }

    return {
      success: true,
      data: new AwsConfiguration(
        result.data.AWS_REGION,
        result.data.AWS_ENDPOINT_URL,
        result.data.AWS_ACCESS_KEY_ID,
        result.data.AWS_SECRET_ACCESS_KEY,
        {
          wagerTransactions: result.data.WAGER_TRANSACTIONS_QUEUE,
          wagerTransactionsDeadLetter:
            result.data.WAGER_TRANSACTIONS_DEAD_LETTER_QUEUE,
          wageringEvents: result.data.WAGERING_EVENTS_QUEUE,
        },
      ),
    };
  }

  static fromEnvironment(environment: Environment): AwsConfiguration {
    const result = AwsConfiguration.parse(environment);
    if (!result.success) {
      throw new InvalidConfigurationError(result.problems);
    }
    return result.data;
  }
}
