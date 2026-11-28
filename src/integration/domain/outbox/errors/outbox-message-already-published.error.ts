import { DomainError } from '../../../../shared/errors/domain.error.js';

export class OutboxMessageAlreadyPublishedError extends DomainError {
  constructor(readonly outboxMessageId: string) {
    super(
      'OUTBOX_MESSAGE_ALREADY_PUBLISHED',
      `The outbox message ${outboxMessageId} was already published`,
    );
  }
}
