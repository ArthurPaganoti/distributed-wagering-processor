import type { InboxMessage } from '../../domain/inbox/inbox-message.js';

export abstract class InboxRepositoryPort {
  abstract receive(message: InboxMessage): Promise<boolean>;

  abstract find(
    consumerName: string,
    messageId: string,
  ): Promise<InboxMessage | undefined>;

  abstract markProcessed(message: InboxMessage): Promise<void>;
}
