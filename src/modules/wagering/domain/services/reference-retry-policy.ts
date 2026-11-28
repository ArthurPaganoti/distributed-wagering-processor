import type { ExponentialBackoff } from '../../../../shared/domain/retry/exponential-backoff.js';

export interface ReferenceRetryPolicy {
  readonly maximumAttempts: number;
  readonly backoff: ExponentialBackoff;
}
