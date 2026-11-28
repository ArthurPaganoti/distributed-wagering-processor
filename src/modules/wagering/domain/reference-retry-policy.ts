import type { ExponentialBackoff } from '../../../core/domain/retry/exponential-backoff.js';

export interface ReferenceRetryPolicy {
  readonly maximumAttempts: number;
  readonly backoff: ExponentialBackoff;
}
