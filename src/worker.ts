import 'reflect-metadata';
import { type INestApplication, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkerConfiguration } from '../infrastructure/configuration/worker/worker-configuration.js';
import { OutboxPublisherLoop } from '../infrastructure/messaging/outbox-publisher-loop.js';
import { SqsQueuePoller } from '../infrastructure/messaging/sqs-queue-poller.js';
import { JsonLogger } from '../infrastructure/observability/json-logger.js';
import { PendingReferenceRetryLoop } from '../infrastructure/scheduling/pending-reference-retry-loop.js';
import { WorkerModule } from './composition/worker.module.js';

const shutdownSignals = ['SIGTERM', 'SIGINT'] as const;
const cleanExitCode = 0;

async function stopGracefully(
  application: INestApplication,
  logger: Logger,
  signal: string,
): Promise<void> {
  logger.log(`Received ${signal}, finishing the messages in progress`);

  await application.close();

  logger.log('Stopped');
  process.exit(cleanExitCode);
}

async function bootstrap() {
  const application = await NestFactory.create(WorkerModule, {
    bufferLogs: true,
  });

  application.useLogger(application.get(JsonLogger));

  const logger = new Logger('Worker');
  let shutdown: Promise<void> | undefined;

  for (const signal of shutdownSignals) {
    process.once(signal, () => {
      shutdown ??= stopGracefully(application, logger, signal);
    });
  }

  await application.listen(application.get(WorkerConfiguration).http.port);
  await application.get(SqsQueuePoller).start();
  application.get(OutboxPublisherLoop).start();
  application.get(PendingReferenceRetryLoop).start();

  logger.log(
    'Consuming the wager transactions queue, publishing the outbox and retrying pending references',
  );
}

await bootstrap();
