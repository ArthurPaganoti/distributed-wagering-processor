import { DomainError } from '../../../../shared/errors/domain.error.js';

export class InvalidLedgerEntryError extends DomainError {
  constructor(
    readonly ledgerEntryId: string,
    readonly reason: string,
  ) {
    super(
      'INVALID_LEDGER_ENTRY',
      `Invalid ledger entry ${ledgerEntryId}: ${reason}`,
    );
  }
}
