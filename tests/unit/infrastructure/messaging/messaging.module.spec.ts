import { SQSClient } from '@aws-sdk/client-sqs';
import { Test } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ConfigurationModule } from '../../../../infrastructure/configuration/configuration.module.js';
import { MessagingModule } from '../../../../infrastructure/messaging/messaging.module.js';
import { testEnvironment } from '../../../support/test-environment.js';

describe('MessagingModule', () => {
  let originalEnvironment: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalEnvironment = { ...process.env };
    process.env = { ...testEnvironment };
  });

  afterEach(() => {
    process.env = originalEnvironment;
  });

  it('provides a queue client built from the aws configuration', async () => {
    const testingModule = await Test.createTestingModule({
      imports: [ConfigurationModule, MessagingModule],
    }).compile();

    const queueClient = testingModule.get(SQSClient);

    expect(queueClient).toBeInstanceOf(SQSClient);
    expect(await queueClient.config.region()).toBe(testEnvironment.AWS_REGION);
    await testingModule.close();
  });

  it('releases the queue client when the application shuts down', async () => {
    const testingModule = await Test.createTestingModule({
      imports: [ConfigurationModule, MessagingModule],
    }).compile();
    const queueClient = testingModule.get(SQSClient);
    let destroyed = false;
    const originalDestroy = queueClient.destroy.bind(queueClient);

    queueClient.destroy = () => {
      destroyed = true;
      originalDestroy();
    };
    testingModule.enableShutdownHooks();

    await testingModule.close();

    expect(destroyed).toBe(true);
  });
});
