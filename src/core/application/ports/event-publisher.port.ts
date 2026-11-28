import type { OutboxMessage } from '../../domain/outbox/outbox-message.js';

export interface PublicationReport {
  readonly publishedIds: ReadonlySet<string>;
  readonly failureReasons: readonly string[];
}

export abstract class EventPublisherPort {
  abstract publish(
    messages: readonly OutboxMessage[],
  ): Promise<PublicationReport>;
}
