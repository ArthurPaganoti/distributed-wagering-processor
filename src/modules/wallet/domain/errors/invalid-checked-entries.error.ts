import { DomainError } from '../../../../shared/errors/domain.error.js';

export class InvalidCheckedEntriesError extends DomainError {
  constructor(readonly receivedCount: number) {
    super(
      'INVALID_CHECKED_ENTRIES',
      `A reconciliation needs a whole number of checked entries, zero or more, but received ${String(receivedCount)}`,
    );
  }
}
