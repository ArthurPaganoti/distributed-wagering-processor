import type { WagerTransaction } from '../../domain/entities/wager-transaction.js';

export abstract class WagerTransactionReaderPort {
  abstract findById(
    transactionId: string,
  ): Promise<WagerTransaction | undefined>;

  abstract findByExternalTransactionId(
    providerId: string,
    externalTransactionId: string,
  ): Promise<WagerTransaction | undefined>;
}
