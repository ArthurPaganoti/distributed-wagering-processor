import type { LoggerService } from '@nestjs/common';
import { describe, expect, it } from 'bun:test';
import { OutboxPublisherLoop } from '../../../../infrastructure/messaging/outbox-publisher-loop.js';
import type {
  OutboxPublicationResult,
  PublishOutboxMessagesUseCase,
} from '../../../../src/integration/application/use-cases/publish-outbox-messages/publish-outbox-messages.use-case.js';

function scriptedUseCase(results: OutboxPublicationResult[]) {
  let runs = 0;
  const useCase = {
    execute: () => {
      const result = results[runs] ?? {
        claimed: 0,
        published: 0,
        failed: 0,
        failureReasons: [],
      };

      runs += 1;

      return Promise.resolve(result);
    },
  } as unknown as PublishOutboxMessagesUseCase;

  return { useCase, runs: () => runs };
}

describe('OutboxPublisherLoop', () => {
  it('keeps publishing while there are claimed events and warns about the failed ones', async () => {
    const warnings: string[] = [];
    const logger: LoggerService = {
      log: () => undefined,
      error: () => undefined,
      warn: (message: unknown) => {
        warnings.push(String(message));
      },
    };
    const { useCase, runs } = scriptedUseCase([
      { claimed: 10, published: 10, failed: 0, failureReasons: [] },
      {
        claimed: 3,
        published: 1,
        failed: 2,
        failureReasons: [
          'ThrottlingException: slow down',
          'ThrottlingException: slow down',
        ],
      },
    ]);
    const loop = new OutboxPublisherLoop(
      useCase,
      { idlePauseMilliseconds: 60_000, failurePauseMilliseconds: 60_000 },
      logger,
    );

    loop.start();

    for (let attempt = 0; attempt < 100 && runs() < 3; attempt += 1) {
      await Bun.sleep(5);
    }

    await loop.stop();

    expect(runs()).toBe(3);
    expect(warnings).toEqual([
      '2 of 3 events could not be published and will be retried: ThrottlingException: slow down',
    ]);
  });
});
