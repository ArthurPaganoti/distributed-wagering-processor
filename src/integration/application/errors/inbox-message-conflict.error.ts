import { ApplicationError } from '../../../shared/errors/application.error.js';

export class InboxMessageConflictError extends ApplicationError {
  constructor(
    readonly consumerName: string,
    readonly messageId: string,
  ) {
    super(
      'INBOX_MESSAGE_CONFLICT',
      `The message ${messageId} was already received by ${consumerName} with a different content`,
    );
  }
}
