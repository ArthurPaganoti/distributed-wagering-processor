import type { MikroORM } from '@mikro-orm/postgresql';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'bun:test';
import { createTestObjectRelationalMapper } from '../../support/test-database.js';
import { testEnvironment } from '../../support/test-environment.js';

async function runPackageScript(
  scriptName: string,
): Promise<{ exitCode: number; output: string }> {
  const scriptProcess = Bun.spawn(['bun', 'run', scriptName], {
    env: { ...process.env, ...testEnvironment },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const exitCode = await scriptProcess.exited;
  const output =
    (await new Response(scriptProcess.stdout).text()) +
    (await new Response(scriptProcess.stderr).text());

  return { exitCode, output };
}

describe('Migration command line', () => {
  let objectRelationalMapper: MikroORM;

  beforeAll(async () => {
    objectRelationalMapper = await createTestObjectRelationalMapper();
  });

  beforeEach(async () => {
    await objectRelationalMapper.migrator.down({ to: 0 });
  });

  afterAll(async () => {
    await objectRelationalMapper.migrator.up();
    await objectRelationalMapper.close(true);
  });

  it('applies pending migrations with the migration up script', async () => {
    const result = await runPackageScript('migration:up');

    const pendingMigrations =
      await objectRelationalMapper.migrator.getPending();

    expect(result.exitCode).toBe(0);
    expect(pendingMigrations).toHaveLength(0);
  }, 30000);

  it('reverts the last migration with the migration down script', async () => {
    await objectRelationalMapper.migrator.up();

    const executedBefore = await objectRelationalMapper.migrator.getExecuted();

    const result = await runPackageScript('migration:down');

    const executedAfter = await objectRelationalMapper.migrator.getExecuted();

    expect(result.exitCode).toBe(0);
    expect(executedAfter).toHaveLength(executedBefore.length - 1);
  }, 30000);

  it('fails with a clear message when the configuration is invalid', async () => {
    const scriptProcess = Bun.spawn(['bun', 'run', 'migration:up'], {
      env: {
        ...process.env,
        ...testEnvironment,
        POSTGRES_PORT: 'not-a-number',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const exitCode = await scriptProcess.exited;
    const output =
      (await new Response(scriptProcess.stdout).text()) +
      (await new Response(scriptProcess.stderr).text());

    expect(exitCode).not.toBe(0);
    expect(output).toContain('POSTGRES_PORT');
  }, 30000);
});
