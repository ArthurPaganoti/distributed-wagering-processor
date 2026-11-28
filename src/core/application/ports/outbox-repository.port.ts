import type { OutboxMessage } from '../../domain/outbox/outbox-message.js';

export abstract class OutboxRepositoryPort {
  abstract add(messages: readonly OutboxMessage[]): Promise<void>;
}
