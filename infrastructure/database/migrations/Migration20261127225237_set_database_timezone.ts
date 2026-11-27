import { Migration } from '@mikro-orm/migrations';

export class Migration20261127225237_set_database_timezone extends Migration {
  override name = 'Migration20261127225237_set_database_timezone';

  override up(): void {
    this.addSql(`
      DO $$
      BEGIN
        EXECUTE format('ALTER DATABASE %I SET timezone TO %L', current_database(), 'UTC');
      END
      $$;
    `);
  }

  override down(): void {
    this.addSql(`
      DO $$
      BEGIN
        EXECUTE format('ALTER DATABASE %I RESET timezone', current_database());
      END
      $$;
    `);
  }
}
