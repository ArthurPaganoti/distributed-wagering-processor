import { SQSClient } from '@aws-sdk/client-sqs';
import { MikroORM } from '@mikro-orm/postgresql';
import { Logger, Module } from '@nestjs/common';
import { Registry } from 'prom-client';
import { AwsConfiguration } from '../../infrastructure/configuration/aws/aws-configuration.js';
import { ConfigurationModule } from '../../infrastructure/configuration/configuration.module.js';
import { WorkerConfiguration } from '../../infrastructure/configuration/worker/worker-configuration.js';
import { DatabaseModule } from '../../infrastructure/database/database.module.js';
import { MikroOrmOutboxStore } from '../../infrastructure/database/repositories/mikro-orm-outbox-store.js';
import { MikroOrmPendingReferenceStore } from '../../infrastructure/database/repositories/mikro-orm-pending-reference-store.js';
import { HealthModule } from '../../infrastructure/health/health.module.js';
import { MessagingModule } from '../../infrastructure/messaging/messaging.module.js';
import { OutboxPublisherLoop } from '../../infrastructure/messaging/outbox-publisher-loop.js';
import { SqsEventPublisher } from '../../infrastructure/messaging/sqs-event-publisher.js';
import { SqsQueuePoller } from '../../infrastructure/messaging/sqs-queue-poller.js';
import { ObservabilityModule } from '../../infrastructure/observability/observability.module.js';
import { registerOutboxBacklogGauges } from '../../infrastructure/observability/outbox-backlog-gauge.js';
import { PendingReferenceRetryLoop } from '../../infrastructure/scheduling/pending-reference-retry-loop.js';
import { SystemModule } from '../../infrastructure/system/system.module.js';
import { PublishOutboxMessagesUseCase } from '../integration/application/use-cases/publish-outbox-messages/publish-outbox-messages.use-case.js';
import { OperationsModule } from '../modules/operations/operations.module.js';
import { WagerTransactionConsumer } from '../modules/wagering/adapters/inbound/messaging/wager-transaction-consumer.js';
import { WageringUnitOfWorkPort } from '../modules/wagering/application/ports/wagering-unit-of-work.port.js';
import { WagerTransactionProcessor } from '../modules/wagering/application/services/wager-transaction-processor.js';
import { RecordWagerTransactionFailureUseCase } from '../modules/wagering/application/use-cases/record-wager-transaction-failure/record-wager-transaction-failure.use-case.js';
import { RetryPendingReferencesUseCase } from '../modules/wagering/application/use-cases/retry-pending-references/retry-pending-references.use-case.js';
import { SubmitWagerTransactionUseCase } from '../modules/wagering/application/use-cases/submit-wager-transaction/submit-wager-transaction.use-case.js';
import { wagerSubmissionProviders } from '../modules/wagering/wager-submission.providers.js';
import { ClockPort } from '../shared/application/ports/clock.port.js';
import { IdentifierGeneratorPort } from '../shared/application/ports/identifier-generator.port.js';
import { LogContextPort } from '../shared/application/ports/log-context.port.js';
import { TelemetryPort } from '../shared/application/ports/telemetry.port.js';

const queueBatchSize = 10;
const pendingReferenceBatchSize = 10;
const pauseAfterFailureMilliseconds = 1_000;
const millisecondsPerSecond = 1_000;
const outboxBacklogGaugesToken = Symbol('OutboxBacklogGauges');

@Module({
  imports: [
    ConfigurationModule,
    DatabaseModule,
    SystemModule,
    MessagingModule,
    HealthModule,
    ObservabilityModule,
    OperationsModule,
  ],
  providers: [
    ...wagerSubmissionProviders,
    {
      provide: outboxBacklogGaugesToken,
      inject: [Registry, MikroORM],
      useFactory: (registry: Registry, objectRelationalMapper: MikroORM) => {
        registerOutboxBacklogGauges(registry, objectRelationalMapper);

        return outboxBacklogGaugesToken;
      },
    },
    {
      provide: WagerTransactionConsumer,
      inject: [
        SubmitWagerTransactionUseCase,
        RecordWagerTransactionFailureUseCase,
        AwsConfiguration,
        TelemetryPort,
        LogContextPort,
      ],
      useFactory: (
        submitWagerTransaction: SubmitWagerTransactionUseCase,
        recordFailure: RecordWagerTransactionFailureUseCase,
        awsConfiguration: AwsConfiguration,
        telemetry: TelemetryPort,
        logContext: LogContextPort,
      ) =>
        new WagerTransactionConsumer(
          submitWagerTransaction,
          recordFailure,
          awsConfiguration.consumer,
          new Logger(WagerTransactionConsumer.name),
          telemetry,
          logContext,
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
        TelemetryPort,
      ],
      useFactory: (
        objectRelationalMapper: MikroORM,
        queueClient: SQSClient,
        clock: ClockPort,
        awsConfiguration: AwsConfiguration,
        workerConfiguration: WorkerConfiguration,
        telemetry: TelemetryPort,
      ) =>
        new PublishOutboxMessagesUseCase(
          new MikroOrmOutboxStore(objectRelationalMapper),
          new SqsEventPublisher(
            queueClient,
            awsConfiguration.queues.wageringEvents,
          ),
          clock,
          {
            batchSize: workerConfiguration.publisher.batchSize,
            leaseMilliseconds:
              workerConfiguration.publisher.leaseSeconds *
              millisecondsPerSecond,
          },
          telemetry,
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
      provide: RetryPendingReferencesUseCase,
      inject: [
        MikroORM,
        WageringUnitOfWorkPort,
        WagerTransactionProcessor,
        ClockPort,
        IdentifierGeneratorPort,
        WorkerConfiguration,
        TelemetryPort,
      ],
      useFactory: (
        objectRelationalMapper: MikroORM,
        unitOfWork: WageringUnitOfWorkPort,
        processor: WagerTransactionProcessor,
        clock: ClockPort,
        identifiers: IdentifierGeneratorPort,
        workerConfiguration: WorkerConfiguration,
        telemetry: TelemetryPort,
      ) => {
        const schedule = workerConfiguration.pendingReferences;

        return new RetryPendingReferencesUseCase(
          new MikroOrmPendingReferenceStore(objectRelationalMapper),
          unitOfWork,
          processor,
          clock,
          identifiers,
          {
            batchSize: pendingReferenceBatchSize,
            leaseMilliseconds: schedule.leaseSeconds * millisecondsPerSecond,
            policy: {
              maximumAttempts: schedule.maximumAttempts,
              backoff: {
                initialDelay: schedule.initialDelayMilliseconds,
                maximumDelay: schedule.maximumDelayMilliseconds,
              },
            },
          },
          telemetry,
        );
      },
    },
    {
      provide: PendingReferenceRetryLoop,
      inject: [RetryPendingReferencesUseCase, WorkerConfiguration],
      useFactory: (
        retryPendingReferences: RetryPendingReferencesUseCase,
        workerConfiguration: WorkerConfiguration,
      ) =>
        new PendingReferenceRetryLoop(
          retryPendingReferences,
          {
            idlePauseMilliseconds:
              workerConfiguration.pendingReferences.pollIntervalMilliseconds,
            failurePauseMilliseconds: pauseAfterFailureMilliseconds,
          },
          new Logger(PendingReferenceRetryLoop.name),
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
