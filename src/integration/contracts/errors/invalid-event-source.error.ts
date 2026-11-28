import { DomainError } from '../../../shared/errors/domain.error.js';

export class InvalidEventSourceError extends DomainError {
  constructor(
    readonly eventType: string,
    readonly reason: string,
  ) {
    super('INVALID_EVENT_SOURCE', `Cannot create ${eventType}: ${reason}`);
  }
}
