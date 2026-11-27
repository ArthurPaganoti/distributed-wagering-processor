import { afterEach, beforeEach, describe, it } from 'bun:test';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { ApplicationModule } from '../src/application.module.js';

describe('Application', () => {
  let application: INestApplication;

  beforeEach(async () => {
    const testingModule = await Test.createTestingModule({
      imports: [ApplicationModule],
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
