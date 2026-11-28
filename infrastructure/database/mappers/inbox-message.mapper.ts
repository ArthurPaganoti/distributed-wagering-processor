import type { InferEntity } from '@mikro-orm/postgresql';
import { InboxMessage } from '../../../src/integration/domain/inbox/inbox-message.js';
import type { InboxMessageRecord } from '../records/inbox-message.record.js';

export type InboxMessageRow = InferEntity<typeof InboxMessageRecord>;

export function inboxMessageToRow(message: InboxMessage): InboxMessageRow {
  return {
    consumerName: message.consumerName,
    messageId: message.messageId,
    payloadHash: message.payloadHash,
    receivedAt: message.receivedAt,
    processedAt: message.processedAt ?? null,
  };
}

export function inboxMessageFromRow(row: InboxMessageRow): InboxMessage {
  return InboxMessage.rehydrate({
    consumerName: row.consumerName,
    messageId: row.messageId,
    payloadHash: row.payloadHash,
    receivedAt: row.receivedAt,
    processedAt: row.processedAt ?? undefined,
  });
}
