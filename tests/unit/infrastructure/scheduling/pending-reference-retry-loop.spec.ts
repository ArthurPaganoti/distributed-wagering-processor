import type { LoggerService } from '@nestjs/common';
import { describe, expect, it } from 'bun:test';
import { PendingReferenceRetryLoop } from '../../../../infrastructure/scheduling/pending-reference-retry-loop.js';
import type {
  PendingReferenceRetryResult,
  RetryPendingReferencesUseCase,
} from '../../../../src/modules/wagering/application/use-cases/retry-pending-references/retry-pending-references.use-case.js';

const nothingClaimed: PendingReferenceRetryResult = {
  claimed: 0,
  processed: 0,
  rejected: 0,
  stillWaiting: 0,
  alreadyFinished: 0,
  failed: 0,
  failureReasons: [],
};

function scriptedUseCase(results: PendingReferenceRetryResult[]) {
  let runs = 0;
  const useCase = {
    execute: () => {
      const result = results[runs] ?? nothingClaimed;

      runs += 1;

      return Promise.resolve(result);
    },
  } as unknown as RetryPendingReferencesUseCase;

  return { useCase, runs: () => runs };
}

describe('PendingReferenceRetryLoop', () => {
  it('keeps retrying while it claims pending references and warns about the failed ones', async () => {
    const warnings: string[] = [];
    const logger: LoggerService = {
      log: () => undefined,
      error: () => undefined,
      warn: (message: unknown) => {
        warnings.push(String(message));
      },
    };
    const { useCase, runs } = scriptedUseCase([
      { ...nothingClaimed, claimed: 10, processed: 10 },
      {
        ...nothingClaimed,
        claimed: 3,
        stillWaiting: 1,
        failed: 2,
        failureReasons: ['Error: database is down', 'Error: database is down'],
      },
    ]);
    const loop = new PendingReferenceRetryLoop(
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
      '2 of 3 pending references could not be retried and will be tried again after the lease: Error: database is down',
    ]);
  });
});
