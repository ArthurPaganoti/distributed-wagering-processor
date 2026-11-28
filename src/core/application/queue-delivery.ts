import { InboxMessage } from '../domain/inbox/inbox-message.js';
import type { InboxRepositoryPort } from './ports/inbox-repository.port.js';

export interface QueueDelivery {
  readonly consumerName: string;
  readonly messageId: string;
  readonly payloadHash: string;
}

export type DeliveryReception =
  | {
      readonly isRedelivery: false;
      readonly inboxMessage: InboxMessage | undefined;
    }
  | { readonly isRedelivery: true; readonly inboxMessage: InboxMessage };

export async function receiveDelivery(
  delivery: QueueDelivery | undefined,
  receivedAt: Date,
  inbox: InboxRepositoryPort,
): Promise<DeliveryReception> {
  if (delivery === undefined) {
    return { isRedelivery: false, inboxMessage: undefined };
  }

  const inboxMessage = InboxMessage.receive({ ...delivery, receivedAt });
  const isFirstReception = await inbox.receive(inboxMessage);

  if (isFirstReception) {
    return { isRedelivery: false, inboxMessage };
  }

  return { isRedelivery: true, inboxMessage };
}

export async function completeDelivery(
  inboxMessage: InboxMessage | undefined,
  processedAt: Date,
  inbox: InboxRepositoryPort,
): Promise<void> {
  if (inboxMessage === undefined) {
    return;
  }

  inboxMessage.markProcessed(processedAt);

  await inbox.markProcessed(inboxMessage);
}
