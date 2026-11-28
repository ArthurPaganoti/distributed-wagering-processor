import { ProviderMismatchError } from '../../../../core/application/errors/provider-mismatch.error.js';
import type { WagerTransaction } from '../../domain/wager-transaction.js';
import { WagerTransactionNotFoundError } from '../errors/wager-transaction-not-found.error.js';
import type { WagerTransactionReaderPort } from '../ports/wager-transaction-reader.port.js';

export interface FindProviderWagerTransactionQuery {
  readonly providerId: string;
  readonly externalTransactionId: string;
  readonly authenticatedProviderId: string | undefined;
}

export class FindProviderWagerTransactionUseCase {
  constructor(private readonly transactions: WagerTransactionReaderPort) {}

  async execute(
    query: FindProviderWagerTransactionQuery,
  ): Promise<WagerTransaction> {
    const { providerId, externalTransactionId, authenticatedProviderId } =
      query;
    if (
      authenticatedProviderId !== undefined &&
      authenticatedProviderId !== providerId
    ) {
      throw new ProviderMismatchError(authenticatedProviderId, providerId);
    }
    const transaction = await this.transactions.findByExternalTransactionId(
      providerId,
      externalTransactionId,
    );
    if (transaction === undefined) {
      throw new WagerTransactionNotFoundError(
        `${externalTransactionId} of provider ${providerId}`,
      );
    }
    return transaction;
  }
}
