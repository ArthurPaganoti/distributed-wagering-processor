import type { OutboxMessage } from '../../domain/outbox/outbox-message.js';

export interface OutboxClaim {
  readonly dueAt: Date;
  readonly leaseUntil: Date;
  readonly limit: number;
}

export abstract class OutboxStorePort {
  abstract claimDue(claim: OutboxClaim): Promise<OutboxMessage[]>;

  abstract save(messages: readonly OutboxMessage[]): Promise<void>;
}
