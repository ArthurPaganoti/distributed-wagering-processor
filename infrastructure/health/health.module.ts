import { SQSClient } from '@aws-sdk/client-sqs';
import { MikroORM } from '@mikro-orm/postgresql';
import { Global, Module } from '@nestjs/common';
import { dependencyHealthChecksToken } from '../../src/modules/operations/application/ports/dependency-health-check.port.js';
import { AwsConfiguration } from '../configuration/aws/aws-configuration.js';
import { DatabaseHealthCheck } from '../database/database-health-check.js';
import { MessagingModule } from '../messaging/messaging.module.js';
import { QueueHealthCheck } from '../messaging/queue-health-check.js';

@Global()
@Module({
  imports: [MessagingModule],
  providers: [
    {
      provide: dependencyHealthChecksToken,
      inject: [MikroORM, SQSClient, AwsConfiguration],
      useFactory: (
        objectRelationalMapper: MikroORM,
        queueClient: SQSClient,
        configuration: AwsConfiguration,
      ) => [
        new DatabaseHealthCheck(objectRelationalMapper),
        new QueueHealthCheck(queueClient, [
          configuration.queues.wagerTransactions,
          configuration.queues.wagerTransactionsDeadLetter,
          configuration.queues.wageringEvents,
        ]),
      ],
    },
  ],
  exports: [dependencyHealthChecksToken],
})
export class HealthModule {}
