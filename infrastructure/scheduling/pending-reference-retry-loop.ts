import type { LoggerService } from '@nestjs/common';
import type { RetryPendingReferencesUseCase } from '../../src/modules/wagering/application/use-cases/retry-pending-references/retry-pending-references.use-case.js';
import { PollingLoop } from '../system/polling-loop.js';

const pendingReferenceRetryLoopName = 'Pending reference retry';

export interface PendingReferenceRetryLoopSettings {
  readonly idlePauseMilliseconds: number;
  readonly failurePauseMilliseconds: number;
}

export class PendingReferenceRetryLoop extends PollingLoop {
  constructor(
    retryPendingReferences: RetryPendingReferencesUseCase,
    settings: PendingReferenceRetryLoopSettings,
    logger: LoggerService,
  ) {
    super(
      async () => {
        const result = await retryPendingReferences.execute();

        if (result.failed > 0) {
          const reasons = [...new Set(result.failureReasons)].join('; ');

          logger.warn(
            `${String(result.failed)} of ${String(result.claimed)} pending references could not be retried and will be tried again after the lease: ${reasons}`,
            PendingReferenceRetryLoop.name,
          );
        }

        return result.claimed > 0;
      },
      { name: pendingReferenceRetryLoopName, ...settings },
      logger,
    );
  }
}
