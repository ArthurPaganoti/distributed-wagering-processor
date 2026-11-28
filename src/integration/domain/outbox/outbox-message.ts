import {
  copyDate,
  copyOptionalDate,
} from '../../../shared/domain/dates/copy-date.js';
import {
  type ExponentialBackoff,
  exponentialBackoffDelay,
} from '../../../shared/domain/retry/exponential-backoff.js';
import type { IntegrationEvent } from '../../contracts/integration-event.js';
import { OutboxMessageAlreadyPublishedError } from './errors/outbox-message-already-published.error.js';

export interface OutboxMessageState {
  readonly id: string;
  readonly aggregateId: string;
  readonly eventType: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly occurredAt: Date;
  readonly attempts: number;
  readonly nextAttemptAt: Date | undefined;
  readonly publishedAt: Date | undefined;
}

export const outboxRetryBackoff: ExponentialBackoff = {
  initialDelay: 1_000,
  maximumDelay: 300_000,
};

export class OutboxMessage {
  private constructor(
    readonly id: string,
    readonly aggregateId: string,
    readonly eventType: string,
    readonly payload: Readonly<Record<string, unknown>>,
    readonly occurredAt: Date,
    private currentAttempts: number,
    private scheduledAttemptAt: Date | undefined,
    private recordedPublishedAt: Date | undefined,
  ) {}

  static enqueue(event: IntegrationEvent<unknown>): OutboxMessage {
    const payload = JSON.parse(JSON.stringify(event.toJSON())) as Record<
      string,
      unknown
    >;

    return new OutboxMessage(
      event.eventId,
      event.aggregateId,
      event.eventType,
      payload,
      copyDate(event.occurredAt),
      0,
      undefined,
      undefined,
    );
  }

  static rehydrate(state: OutboxMessageState): OutboxMessage {
    return new OutboxMessage(
      state.id,
      state.aggregateId,
      state.eventType,
      state.payload,
      copyDate(state.occurredAt),
      state.attempts,
      copyOptionalDate(state.nextAttemptAt),
      copyOptionalDate(state.publishedAt),
    );
  }

  get attempts(): number {
    return this.currentAttempts;
  }

  get nextAttemptAt(): Date | undefined {
    return copyOptionalDate(this.scheduledAttemptAt);
  }

  get publishedAt(): Date | undefined {
    return copyOptionalDate(this.recordedPublishedAt);
  }

  isPending(): boolean {
    return this.recordedPublishedAt === undefined;
  }

  isDue(now: Date): boolean {
    const isScheduleReached =
      this.scheduledAttemptAt === undefined ||
      this.scheduledAttemptAt.getTime() <= now.getTime();

    return this.isPending() && isScheduleReached;
  }

  markPublished(at: Date): void {
    this.assertPending();

    this.recordedPublishedAt = copyDate(at);
  }

  scheduleRetry(now: Date): void {
    this.assertPending();

    this.currentAttempts += 1;

    const delayMilliseconds = exponentialBackoffDelay(
      outboxRetryBackoff,
      this.currentAttempts,
    );

    this.scheduledAttemptAt = new Date(now.getTime() + delayMilliseconds);
  }

  private assertPending(): void {
    if (!this.isPending()) {
      throw new OutboxMessageAlreadyPublishedError(this.id);
    }
  }
}
