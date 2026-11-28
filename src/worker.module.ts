import { SQSClient } from '@aws-sdk/client-sqs';
import { MikroORM } from '@mikro-orm/postgresql';
import { Logger, Module } from '@nestjs/common';
import { AwsConfiguration } from '../infrastructure/configuration/aws/aws-configuration.js';
import { ConfigurationModule } from '../infrastructure/configuration/configuration.module.js';
import { WorkerConfiguration } from '../infrastructure/configuration/worker/worker-configuration.js';
import { DatabaseModule } from '../infrastructure/database/database.module.js';
import { MikroOrmOutboxStore } from '../infrastructure/database/repositories/mikro-orm-outbox-store.js';
import { MessagingModule } from '../infrastructure/messaging/messaging.module.js';
import { OutboxPublisherLoop } from '../infrastructure/messaging/outbox-publisher-loop.js';
import {
  maximumSqsBatchSize,
  SqsEventPublisher,
} from '../infrastructure/messaging/sqs-event-publisher.js';
import { SqsQueuePoller } from '../infrastructure/messaging/sqs-queue-poller.js';
import { SystemModule } from '../infrastructure/system/system.module.js';
import { ClockPort } from './core/application/ports/clock.port.js';
import { PublishOutboxMessagesUseCase } from './core/application/use-cases/publish-outbox-messages.use-case.js';
import { RecordWagerTransactionFailureUseCase } from './modules/wagering/application/use-cases/record-wager-transaction-failure.use-case.js';
import { SubmitWagerTransactionUseCase } from './modules/wagering/application/use-cases/submit-wager-transaction.use-case.js';
import { WagerTransactionConsumer } from './modules/wagering/presentation/queue/wager-transaction-consumer.js';
import { wagerSubmissionProviders } from './wager-submission.providers.js';

const queueBatchSize = 10;
const pauseAfterFailureMilliseconds = 1_000;
const millisecondsPerSecond = 1_000;

@Module({
  imports: [ConfigurationModule, DatabaseModule, SystemModule, MessagingModule],
  providers: [
    ...wagerSubmissionProviders,
    {
      provide: WagerTransactionConsumer,
      inject: [
        SubmitWagerTransactionUseCase,
        RecordWagerTransactionFailureUseCase,
        AwsConfiguration,
      ],
      useFactory: (
        submitWagerTransaction: SubmitWagerTransactionUseCase,
        recordFailure: RecordWagerTransactionFailureUseCase,
        awsConfiguration: AwsConfiguration,
      ) =>
        new WagerTransactionConsumer(
          submitWagerTransaction,
          recordFailure,
          awsConfiguration.consumer,
          new Logger(WagerTransactionConsumer.name),
        ),
    },
    {
      provide: PublishOutboxMessagesUseCase,
      inject: [
        MikroORM,
        SQSClient,
        ClockPort,
        AwsConfiguration,
        WorkerConfiguration,
      ],
      useFactory: (
        objectRelationalMapper: MikroORM,
        queueClient: SQSClient,
        clock: ClockPort,
        awsConfiguration: AwsConfiguration,
        workerConfiguration: WorkerConfiguration,
      ) =>
        new PublishOutboxMessagesUseCase(
          new MikroOrmOutboxStore(objectRelationalMapper),
          new SqsEventPublisher(
            queueClient,
            awsConfiguration.queues.wageringEvents,
          ),
          clock,
          {
            batchSize: maximumSqsBatchSize,
            leaseMilliseconds:
              workerConfiguration.publisher.leaseSeconds *
              millisecondsPerSecond,
          },
        ),
    },
    {
      provide: OutboxPublisherLoop,
      inject: [PublishOutboxMessagesUseCase, WorkerConfiguration],
      useFactory: (
        publishOutboxMessages: PublishOutboxMessagesUseCase,
        workerConfiguration: WorkerConfiguration,
      ) =>
        new OutboxPublisherLoop(
          publishOutboxMessages,
          {
            idlePauseMilliseconds:
              workerConfiguration.publisher.pollIntervalMilliseconds,
            failurePauseMilliseconds: pauseAfterFailureMilliseconds,
          },
          new Logger(OutboxPublisherLoop.name),
        ),
    },
    {
      provide: SqsQueuePoller,
      inject: [SQSClient, WagerTransactionConsumer, AwsConfiguration],
      useFactory: (
        queueClient: SQSClient,
        consumer: WagerTransactionConsumer,
        awsConfiguration: AwsConfiguration,
      ) =>
        new SqsQueuePoller(
          queueClient,
          consumer,
          {
            queueName: awsConfiguration.queues.wagerTransactions,
            deadLetterQueueName:
              awsConfiguration.queues.wagerTransactionsDeadLetter,
            waitTimeSeconds: awsConfiguration.consumer.waitTimeSeconds,
            batchSize: queueBatchSize,
            pauseAfterFailureMilliseconds,
          },
          new Logger(SqsQueuePoller.name),
        ),
    },
  ],
})
export class WorkerModule {}
