import type { LoggerService } from '@nestjs/common';
import type { PublishOutboxMessagesUseCase } from '../../src/integration/application/use-cases/publish-outbox-messages/publish-outbox-messages.use-case.js';
import { PollingLoop } from '../system/polling-loop.js';

const outboxPublisherLoopName = 'Outbox publisher';

export interface OutboxPublisherLoopSettings {
  readonly idlePauseMilliseconds: number;
  readonly failurePauseMilliseconds: number;
}

export class OutboxPublisherLoop extends PollingLoop {
  constructor(
    publishOutboxMessages: PublishOutboxMessagesUseCase,
    settings: OutboxPublisherLoopSettings,
    logger: LoggerService,
  ) {
    super(
      async () => {
        const result = await publishOutboxMessages.execute();

        if (result.failed > 0) {
          const reasons = [...new Set(result.failureReasons)].join('; ');

          logger.warn(
            `${String(result.failed)} of ${String(result.claimed)} events could not be published and will be retried: ${reasons}`,
            OutboxPublisherLoop.name,
          );
        }

        return result.claimed > 0;
      },
      { name: outboxPublisherLoopName, ...settings },
      logger,
    );
  }
}
