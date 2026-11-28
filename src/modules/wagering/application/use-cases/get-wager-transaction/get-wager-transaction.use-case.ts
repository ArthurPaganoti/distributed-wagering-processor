import type { WagerTransaction } from '../../../domain/entities/wager-transaction.js';
import { WagerTransactionNotFoundError } from '../../errors/wager-transaction-not-found.error.js';
import type { WagerTransactionReaderPort } from '../../ports/wager-transaction-reader.port.js';

export interface GetWagerTransactionQuery {
  readonly transactionId: string;
  readonly authenticatedProviderId: string | undefined;
}

export class GetWagerTransactionUseCase {
  constructor(private readonly transactions: WagerTransactionReaderPort) {}

  async execute(query: GetWagerTransactionQuery): Promise<WagerTransaction> {
    const transaction = await this.transactions.findById(query.transactionId);

    if (transaction === undefined) {
      throw new WagerTransactionNotFoundError(query.transactionId);
    }

    const belongsToAnotherProvider =
      query.authenticatedProviderId !== undefined &&
      transaction.providerId !== query.authenticatedProviderId;

    if (belongsToAnotherProvider) {
      throw new WagerTransactionNotFoundError(query.transactionId);
    }

    return transaction;
  }
}
