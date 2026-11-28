import type { ClockPort } from '../../../../shared/application/ports/clock.port.js';
import {
  RetrySource,
  type TelemetryPort,
} from '../../../../shared/application/ports/telemetry.port.js';
import type { OutboxMessage } from '../../../domain/outbox/outbox-message.js';
import type {
  EventPublisherPort,
  PublicationReport,
} from '../../ports/event-publisher.port.js';
import type { OutboxStorePort } from '../../ports/outbox-store.port.js';

export interface OutboxPublicationSettings {
  readonly batchSize: number;
  readonly leaseMilliseconds: number;
}

export interface OutboxPublicationResult {
  readonly claimed: number;
  readonly published: number;
  readonly failed: number;
  readonly failureReasons: readonly string[];
}

const nothingToPublish: OutboxPublicationResult = {
  claimed: 0,
  published: 0,
  failed: 0,
  failureReasons: [],
};

export class PublishOutboxMessagesUseCase {
  constructor(
    private readonly store: OutboxStorePort,
    private readonly publisher: EventPublisherPort,
    private readonly clock: ClockPort,
    private readonly settings: OutboxPublicationSettings,
    private readonly telemetry: TelemetryPort,
  ) {}

  async execute(): Promise<OutboxPublicationResult> {
    const claimedAt = this.clock.now();
    const leaseUntil = new Date(
      claimedAt.getTime() + this.settings.leaseMilliseconds,
    );

    const messages = await this.store.claimDue({
      dueAt: claimedAt,
      leaseUntil,
      limit: this.settings.batchSize,
    });

    if (messages.length === 0) {
      return nothingToPublish;
    }

    const report = await this.publishSafely(messages);
    const finishedAt = this.clock.now();

    const published = messages.filter((message) =>
      report.publishedIds.has(message.id),
    );
    const failed = messages.filter(
      (message) => !report.publishedIds.has(message.id),
    );

    for (const message of published) {
      message.markPublished(finishedAt);
    }

    for (const message of failed) {
      message.scheduleRetry(finishedAt);
    }

    await this.store.save(messages);

    this.recordPublication(published, failed, finishedAt);

    return {
      claimed: messages.length,
      published: published.length,
      failed: failed.length,
      failureReasons: report.failureReasons,
    };
  }

  private recordPublication(
    published: readonly OutboxMessage[],
    failed: readonly OutboxMessage[],
    finishedAt: Date,
  ): void {
    if (published.length > 0) {
      this.telemetry.eventsPublished(
        published.map(
          (message) => finishedAt.getTime() - message.occurredAt.getTime(),
        ),
      );
    }

    if (failed.length > 0) {
      this.telemetry.retryScheduled(RetrySource.Outbox, failed.length);
    }
  }

  private async publishSafely(
    messages: readonly OutboxMessage[],
  ): Promise<PublicationReport> {
    try {
      return await this.publisher.publish(messages);
    } catch (error) {
      return { publishedIds: new Set(), failureReasons: [String(error)] };
    }
  }
}
