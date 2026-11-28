import type { MikroORM } from '@mikro-orm/postgresql';
import {
  type ClaimedPendingReference,
  type PendingReferenceClaim,
  PendingReferenceStorePort,
} from '../../../src/modules/wagering/application/ports/pending-reference-store.port.js';
import { translateTransientFailure } from '../translate-transient-failure.js';

interface ClaimedPendingReferenceRow {
  readonly id: string;
  readonly wallet_id: string;
}

const claimDuePendingReferencesSql = `
  UPDATE wager_transactions
  SET next_reference_attempt_at = ?
  WHERE id IN (
    SELECT id FROM wager_transactions
    WHERE status = 'PENDING_REFERENCE'
      AND (next_reference_attempt_at IS NULL OR next_reference_attempt_at <= ?)
    ORDER BY next_reference_attempt_at NULLS FIRST, created_at
    LIMIT ?
    FOR UPDATE SKIP LOCKED
  )
  RETURNING id, wallet_id
`;

function claimedPendingReferenceOf(
  row: ClaimedPendingReferenceRow,
): ClaimedPendingReference {
  return { transactionId: row.id, walletId: row.wallet_id };
}

export class MikroOrmPendingReferenceStore extends PendingReferenceStorePort {
  constructor(private readonly objectRelationalMapper: MikroORM) {
    super();
  }

  async claimDue(
    claim: PendingReferenceClaim,
  ): Promise<ClaimedPendingReference[]> {
    const rows = await translateTransientFailure(() =>
      this.objectRelationalMapper.em
        .fork()
        .getConnection()
        .execute<ClaimedPendingReferenceRow[]>(claimDuePendingReferencesSql, [
          claim.leaseUntil,
          claim.dueAt,
          claim.limit,
        ]),
    );

    return rows.map((row) => claimedPendingReferenceOf(row));
  }
}
