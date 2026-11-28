import type { IntegrationEvent } from '../events/integration-event.js';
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

export const outboxRetryPolicy = {
  initialDelayInMilliseconds: 1_000,
  maximumDelayInMilliseconds: 300_000,
} as const;

function copyDate(date: Date | undefined): Date | undefined {
  return date === undefined ? undefined : new Date(date.getTime());
}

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
      new Date(event.occurredAt.getTime()),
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
      new Date(state.occurredAt.getTime()),
      state.attempts,
      copyDate(state.nextAttemptAt),
      copyDate(state.publishedAt),
    );
  }

  get attempts(): number {
    return this.currentAttempts;
  }

  get nextAttemptAt(): Date | undefined {
    return copyDate(this.scheduledAttemptAt);
  }

  get publishedAt(): Date | undefined {
    return copyDate(this.recordedPublishedAt);
  }

  isPending(): boolean {
    return this.recordedPublishedAt === undefined;
  }

  isDue(now: Date): boolean {
    return (
      this.isPending() &&
      (this.scheduledAttemptAt === undefined ||
        this.scheduledAttemptAt.getTime() <= now.getTime())
    );
  }

  markPublished(at: Date): void {
    this.assertPending();
    this.recordedPublishedAt = new Date(at.getTime());
  }

  scheduleRetry(now: Date): void {
    this.assertPending();
    this.currentAttempts += 1;
    const delay = Math.min(
      outboxRetryPolicy.initialDelayInMilliseconds *
        2 ** (this.currentAttempts - 1),
      outboxRetryPolicy.maximumDelayInMilliseconds,
    );
    this.scheduledAttemptAt = new Date(now.getTime() + delay);
  }

  private assertPending(): void {
    if (!this.isPending()) {
      throw new OutboxMessageAlreadyPublishedError(this.id);
    }
  }
}
