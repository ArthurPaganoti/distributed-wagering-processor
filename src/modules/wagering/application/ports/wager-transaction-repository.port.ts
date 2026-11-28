import type { WagerTransaction } from '../../domain/entities/wager-transaction.js';

export abstract class WagerTransactionRepositoryPort {
  abstract claim(transaction: WagerTransaction): Promise<boolean>;

  abstract add(transaction: WagerTransaction): Promise<void>;

  abstract update(transaction: WagerTransaction): Promise<void>;

  abstract findById(
    transactionId: string,
  ): Promise<WagerTransaction | undefined>;

  abstract findByIdempotencyKey(
    providerId: string,
    idempotencyKey: string,
  ): Promise<WagerTransaction | undefined>;

  abstract findByExternalTransactionId(
    providerId: string,
    externalTransactionId: string,
  ): Promise<WagerTransaction | undefined>;

  abstract makeWaitingReferencesDue(reference: WagerTransaction): Promise<void>;

  abstract hasProcessedReversal(
    referenceTransactionId: string,
  ): Promise<boolean>;
}
