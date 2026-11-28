import { defineEntity, p } from '@mikro-orm/postgresql';
import { sha256Column } from './columns.js';

export const InboxMessageRecord = defineEntity({
  name: 'InboxMessageRecord',
  tableName: 'inbox_messages',
  properties: {
    consumerName: p.text().primary(),
    messageId: p.text().primary(),
    payloadHash: sha256Column(),
    receivedAt: p.datetime(),
    processedAt: p.datetime().nullable(),
  },
});
