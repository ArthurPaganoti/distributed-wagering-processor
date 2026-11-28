import { Migration } from '@mikro-orm/migrations';

export class Migration20261128182808_add_amount_out_of_range_code extends Migration {
  override name = 'Migration20261128182808_add_amount_out_of_range_code';

  override up(): void {
    this.addSql(`
      ALTER TABLE wager_transactions
        DROP CONSTRAINT wager_transactions_failure_code_valid,
        ADD CONSTRAINT wager_transactions_failure_code_valid CHECK (
          (status IN ('PENDING', 'PENDING_REFERENCE', 'PROCESSED') AND failure_code IS NULL)
          OR (
            status = 'REJECTED'
            AND failure_code IS NOT NULL
            AND failure_code IN (
                'INSUFFICIENT_FUNDS',
                'REVERSAL_WOULD_OVERDRAW',
                'REFERENCE_NOT_FOUND',
                'REFERENCE_MISMATCH',
                'REFERENCE_NOT_PROCESSED',
                'INVALID_REFERENCE_KIND',
                'ALREADY_REVERSED',
                'AMOUNT_MISMATCH',
                'CURRENCY_MISMATCH',
                'WALLET_OWNER_MISMATCH',
                'AMOUNT_OUT_OF_RANGE'
            )
          )
          OR (
            status = 'FAILED'
            AND failure_code IS NOT NULL
            AND failure_code = 'PROCESSING_FAILED'
          )
        )
    `);
  }

  override down(): void {
    this.addSql(`
      ALTER TABLE wager_transactions
        DROP CONSTRAINT wager_transactions_failure_code_valid,
        ADD CONSTRAINT wager_transactions_failure_code_valid CHECK (
          (status IN ('PENDING', 'PENDING_REFERENCE', 'PROCESSED') AND failure_code IS NULL)
          OR (
            status = 'REJECTED'
            AND failure_code IS NOT NULL
            AND failure_code IN (
                'INSUFFICIENT_FUNDS',
                'REVERSAL_WOULD_OVERDRAW',
                'REFERENCE_NOT_FOUND',
                'REFERENCE_MISMATCH',
                'REFERENCE_NOT_PROCESSED',
                'INVALID_REFERENCE_KIND',
                'ALREADY_REVERSED',
                'AMOUNT_MISMATCH',
                'CURRENCY_MISMATCH',
                'WALLET_OWNER_MISMATCH'
            )
          )
          OR (
            status = 'FAILED'
            AND failure_code IS NOT NULL
            AND failure_code = 'PROCESSING_FAILED'
          )
        ) NOT VALID
    `);
  }
}
