import 'reflect-metadata';
import { type INestApplicationContext, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { OutboxPublisherLoop } from '../infrastructure/messaging/outbox-publisher-loop.js';
import { SqsQueuePoller } from '../infrastructure/messaging/sqs-queue-poller.js';
import { WorkerModule } from './worker.module.js';

const shutdownSignals = ['SIGTERM', 'SIGINT'] as const;
const cleanExitCode = 0;

async function stopGracefully(
  application: INestApplicationContext,
  logger: Logger,
  signal: string,
): Promise<void> {
  logger.log(`Received ${signal}, finishing the messages in progress`);

  await application.close();

  logger.log('Stopped');
  process.exit(cleanExitCode);
}

async function bootstrap() {
  const application = await NestFactory.createApplicationContext(WorkerModule);
  const logger = new Logger('Worker');
  let shutdown: Promise<void> | undefined;

  for (const signal of shutdownSignals) {
    process.once(signal, () => {
      shutdown ??= stopGracefully(application, logger, signal);
    });
  }

  await application.get(SqsQueuePoller).start();
  application.get(OutboxPublisherLoop).start();

  logger.log(
    'Consuming the wager transactions queue and publishing the outbox',
  );
}

await bootstrap();
