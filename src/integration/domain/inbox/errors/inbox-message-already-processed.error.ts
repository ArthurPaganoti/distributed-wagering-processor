import { DomainError } from '../../../../shared/errors/domain.error.js';

export class InboxMessageAlreadyProcessedError extends DomainError {
  constructor(
    readonly consumerName: string,
    readonly messageId: string,
  ) {
    super(
      'INBOX_MESSAGE_ALREADY_PROCESSED',
      `The message ${messageId} was already processed by ${consumerName}`,
    );
  }
}
