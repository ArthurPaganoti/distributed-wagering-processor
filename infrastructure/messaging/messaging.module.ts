import { SQSClient } from '@aws-sdk/client-sqs';
import { Module, type OnApplicationShutdown } from '@nestjs/common';
import { AwsConfiguration } from '../configuration/aws/aws-configuration.js';
import { createQueueClient } from './create-queue-client.js';

@Module({
  providers: [
    {
      provide: SQSClient,
      inject: [AwsConfiguration],
      useFactory: createQueueClient,
    },
  ],
  exports: [SQSClient],
})
export class MessagingModule implements OnApplicationShutdown {
  constructor(private readonly queueClient: SQSClient) {}

  onApplicationShutdown(): void {
    this.queueClient.destroy();
  }
}
