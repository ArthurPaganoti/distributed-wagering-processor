import { describe, expect, it } from 'bun:test';
import { AwsConfiguration } from '../../../../infrastructure/configuration/aws/aws-configuration.js';
import { createQueueClient } from '../../../../infrastructure/messaging/create-queue-client.js';

const awsEnvironment = {
  AWS_REGION: 'sa-east-1',
  AWS_ENDPOINT_URL: 'http://localhost:4566',
  AWS_ACCESS_KEY_ID: 'access-key',
  AWS_SECRET_ACCESS_KEY: 'secret-key',
  WAGER_TRANSACTIONS_QUEUE: 'wager-transactions.fifo',
  WAGER_TRANSACTIONS_DEAD_LETTER_QUEUE: 'wager-transactions-dlq.fifo',
  WAGERING_EVENTS_QUEUE: 'wagering-events.fifo',
};

describe('createQueueClient', () => {
  it('uses the configured region', async () => {
    const queueClient = createQueueClient(
      AwsConfiguration.fromEnvironment(awsEnvironment),
    );

    expect(await queueClient.config.region()).toBe('sa-east-1');
    queueClient.destroy();
  });

  it('uses the configured credentials', async () => {
    const queueClient = createQueueClient(
      AwsConfiguration.fromEnvironment(awsEnvironment),
    );

    const credentials = await queueClient.config.credentials();

    expect(credentials.accessKeyId).toBe('access-key');
    expect(credentials.secretAccessKey).toBe('secret-key');
    queueClient.destroy();
  });

  it('points to the configured endpoint', async () => {
    const queueClient = createQueueClient(
      AwsConfiguration.fromEnvironment(awsEnvironment),
    );

    const endpoint = await queueClient.config.endpoint?.();

    expect(endpoint?.hostname).toBe('localhost');
    expect(endpoint?.port).toBe(4566);
    queueClient.destroy();
  });

  it('leaves the endpoint to the sdk when none is configured', () => {
    const queueClient = createQueueClient(
      AwsConfiguration.fromEnvironment({
        ...awsEnvironment,
        AWS_ENDPOINT_URL: undefined,
      }),
    );

    expect(queueClient.config.endpoint).toBeUndefined();
    queueClient.destroy();
  });
});
