import type { EntityManager } from '@mikro-orm/postgresql';
import { InboxRepositoryPort } from '../../../src/integration/application/ports/inbox-repository.port.js';
import type { InboxMessage } from '../../../src/integration/domain/inbox/inbox-message.js';
import {
  inboxMessageFromRow,
  inboxMessageToRow,
} from '../mappers/inbox-message.mapper.js';
import { InboxMessageRecord } from '../records/inbox-message.record.js';

export class MikroOrmInboxRepository extends InboxRepositoryPort {
  constructor(private readonly entityManager: EntityManager) {
    super();
  }

  async receive(message: InboxMessage): Promise<boolean> {
    const result = await this.entityManager
      .createQueryBuilder(InboxMessageRecord)
      .insert(inboxMessageToRow(message))
      .onConflict(['consumerName', 'messageId'])
      .ignore()
      .execute();

    return result.affectedRows === 1;
  }

  async find(
    consumerName: string,
    messageId: string,
  ): Promise<InboxMessage | undefined> {
    const row = await this.entityManager.findOne(
      InboxMessageRecord,
      { consumerName, messageId },
      { disableIdentityMap: true },
    );

    return row === null ? undefined : inboxMessageFromRow(row);
  }

  async markProcessed(message: InboxMessage): Promise<void> {
    await this.entityManager.nativeUpdate(
      InboxMessageRecord,
      { consumerName: message.consumerName, messageId: message.messageId },
      { processedAt: message.processedAt ?? null },
    );
  }
}
