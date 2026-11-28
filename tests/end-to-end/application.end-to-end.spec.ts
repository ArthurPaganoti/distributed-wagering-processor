import { MikroORM } from '@mikro-orm/postgresql';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'bun:test';
import request from 'supertest';
import { RootModule } from '../../src/composition/root.module.js';
import { createTestObjectRelationalMapper } from '../support/test-database.js';
import { applyTestEnvironment } from '../support/test-environment.js';

describe('Application', () => {
  let application: INestApplication;

  beforeAll(async () => {
    const objectRelationalMapper = await createTestObjectRelationalMapper();

    await objectRelationalMapper.close(true);
  });

  beforeEach(async () => {
    applyTestEnvironment();

    const testingModule = await Test.createTestingModule({
      imports: [RootModule],
    }).compile();

    application = testingModule.createNestApplication();
    await application.init();
  });

  afterEach(async () => {
    await application.close();
  });

  it('responds with not found for an unmapped route', async () => {
    await request(application.getHttpServer())
      .get('/unmapped-route')
      .expect(404);
  });

  it('connects to the configured database', async () => {
    const objectRelationalMapper = application.get(MikroORM);

    const rows = await objectRelationalMapper.em
      .getConnection()
      .execute<{ databaseName: string }[]>(
        'SELECT current_database() AS "databaseName"',
      );

    expect(rows[0]?.databaseName).toBe('wagering_test');
  });

  it('closes the database connection when the application stops', async () => {
    const stoppingModule = await Test.createTestingModule({
      imports: [RootModule],
    }).compile();
    const stoppingApplication = await stoppingModule
      .createNestApplication()
      .init();
    const objectRelationalMapper = stoppingApplication.get(MikroORM);

    await objectRelationalMapper.em.getConnection().execute('SELECT 1');

    await stoppingApplication.close();

    expect(await objectRelationalMapper.isConnected()).toBe(false);
  });
});
