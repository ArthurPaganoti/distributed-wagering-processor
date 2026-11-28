import type { EntityManager } from '@mikro-orm/postgresql';
import { OutboxRepositoryPort } from '../../../src/integration/application/ports/outbox-repository.port.js';
import type { OutboxMessage } from '../../../src/integration/domain/outbox/outbox-message.js';
import { outboxMessageToRow } from '../mappers/outbox-message.mapper.js';
import { OutboxMessageRecord } from '../records/outbox-message.record.js';

export class MikroOrmOutboxRepository extends OutboxRepositoryPort {
  constructor(private readonly entityManager: EntityManager) {
    super();
  }

  async add(messages: readonly OutboxMessage[]): Promise<void> {
    if (messages.length === 0) {
      return;
    }

    await this.entityManager.insertMany(
      OutboxMessageRecord,
      messages.map((message) => outboxMessageToRow(message)),
    );
  }
}
