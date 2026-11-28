import { type EntityManager } from '@mikro-orm/postgresql';
import { ExternalTransactionConflictError } from '../../../src/modules/wagering/application/errors/external-transaction-conflict.error.js';
import { WagerTransactionRepositoryPort } from '../../../src/modules/wagering/application/ports/wager-transaction-repository.port.js';
import type { WagerTransaction } from '../../../src/modules/wagering/domain/entities/wager-transaction.js';
import { reversalKinds } from '../../../src/modules/wagering/domain/services/wager-transaction-kind-policy.js';
import { WagerTransactionStatus } from '../../../src/modules/wagering/domain/value-objects/wager-transaction-status.js';
import { isUniqueViolationOf } from '../is-unique-violation-of.js';
import {
  wagerTransactionFromRow,
  wagerTransactionOutcomeToRow,
  wagerTransactionToRow,
} from '../mappers/wager-transaction.mapper.js';
import { WagerTransactionRecord } from '../records/wager-transaction.record.js';

const externalTransactionConstraint = 'wager_transactions_external_id_unique';

const makeWaitingReferencesDueSql = `
  UPDATE wager_transactions
  SET next_reference_attempt_at = NULL
  WHERE id IN (
    SELECT id FROM wager_transactions
    WHERE provider_id = ?
      AND reference_external_transaction_id = ?
      AND status = 'PENDING_REFERENCE'
      AND next_reference_attempt_at IS NOT NULL
    FOR UPDATE SKIP LOCKED
  )
`;

export class MikroOrmWagerTransactionRepository extends WagerTransactionRepositoryPort {
  constructor(private readonly entityManager: EntityManager) {
    super();
  }

  async claim(transaction: WagerTransaction): Promise<boolean> {
    const result = await this.guardExternalTransaction(transaction, () =>
      this.entityManager
        .createQueryBuilder(WagerTransactionRecord)
        .insert(wagerTransactionToRow(transaction))
        .onConflict(['providerId', 'idempotencyKey'])
        .ignore()
        .execute(),
    );

    return result.affectedRows === 1;
  }

  async add(transaction: WagerTransaction): Promise<void> {
    await this.guardExternalTransaction(transaction, () =>
      this.entityManager.insert(
        WagerTransactionRecord,
        wagerTransactionToRow(transaction),
      ),
    );
  }

  async update(transaction: WagerTransaction): Promise<void> {
    await this.entityManager.nativeUpdate(
      WagerTransactionRecord,
      { id: transaction.id },
      wagerTransactionOutcomeToRow(transaction),
    );
  }

  async findById(transactionId: string): Promise<WagerTransaction | undefined> {
    return this.findOne({ id: transactionId });
  }

  async findByIdempotencyKey(
    providerId: string,
    idempotencyKey: string,
  ): Promise<WagerTransaction | undefined> {
    return this.findOne({ providerId, idempotencyKey });
  }

  async findByExternalTransactionId(
    providerId: string,
    externalTransactionId: string,
  ): Promise<WagerTransaction | undefined> {
    return this.findOne({ providerId, externalTransactionId });
  }

  async makeWaitingReferencesDue(reference: WagerTransaction): Promise<void> {
    await this.entityManager.execute(makeWaitingReferencesDueSql, [
      reference.providerId,
      reference.externalTransactionId,
    ]);
  }

  async hasProcessedReversal(referenceTransactionId: string): Promise<boolean> {
    const count = await this.entityManager.count(WagerTransactionRecord, {
      referenceTransactionId,
      status: WagerTransactionStatus.Processed,
      kind: [...reversalKinds],
    });

    return count > 0;
  }

  private async findOne(
    where: Partial<
      Record<
        'id' | 'providerId' | 'idempotencyKey' | 'externalTransactionId',
        string
      >
    >,
  ): Promise<WagerTransaction | undefined> {
    const row = await this.entityManager.findOne(
      WagerTransactionRecord,
      where,
      {
        disableIdentityMap: true,
      },
    );

    return row === null ? undefined : wagerTransactionFromRow(row);
  }

  private async guardExternalTransaction<Result>(
    transaction: WagerTransaction,
    insert: () => Promise<Result>,
  ): Promise<Result> {
    try {
      return await insert();
    } catch (error) {
      if (isUniqueViolationOf(error, externalTransactionConstraint)) {
        throw new ExternalTransactionConflictError(
          transaction.providerId,
          transaction.externalTransactionId,
        );
      }

      throw error;
    }
  }
}
