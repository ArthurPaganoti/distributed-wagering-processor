const backoffMultiplier = 2;
const firstAttempt = 1;

export interface ExponentialBackoff {
  readonly initialDelay: number;
  readonly maximumDelay: number;
}

export function exponentialBackoffDelay(
  backoff: ExponentialBackoff,
  attempt: number,
): number {
  const attemptsAfterTheFirst = Math.max(attempt - firstAttempt, 0);
  const exponentialDelay =
    backoff.initialDelay * backoffMultiplier ** attemptsAfterTheFirst;

  return Math.min(exponentialDelay, backoff.maximumDelay);
}
