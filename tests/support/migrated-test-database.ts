import { createTestObjectRelationalMapper } from './test-database.js';

export async function migrateTestDatabase(): Promise<void> {
  const objectRelationalMapper = await createTestObjectRelationalMapper();

  await objectRelationalMapper.migrator.down({ to: 0 });
  await objectRelationalMapper.migrator.up();
  await objectRelationalMapper.close(true);
}
