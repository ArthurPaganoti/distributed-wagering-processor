import { Migration } from '@mikro-orm/migrations';

export class Migration20261128185828_index_pending_references_by_reference extends Migration {
  override name =
    'Migration20261128185828_index_pending_references_by_reference';

  override up(): void {
    this.addSql(`
      CREATE INDEX wager_transactions_pending_by_reference
      ON wager_transactions (provider_id, reference_external_transaction_id)
      WHERE status = 'PENDING_REFERENCE'
    `);
  }

  override down(): void {
    this.addSql('DROP INDEX wager_transactions_pending_by_reference');
  }
}
