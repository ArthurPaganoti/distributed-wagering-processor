import { afterEach, beforeEach, describe, it } from 'bun:test';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { RootModule } from '../src/root.module.js';
import { applyTestEnvironment } from './support/test-environment.js';

describe('Application', () => {
  let application: INestApplication;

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
});
