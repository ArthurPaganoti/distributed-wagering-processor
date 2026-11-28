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
import {
  type CallerIdentity,
  ProviderIdentityPort,
} from '../../src/shared/application/ports/provider-identity.port.js';
import { createTestObjectRelationalMapper } from '../support/test-database.js';
import { applyTestEnvironment } from '../support/test-environment.js';

class RejectingProviderIdentity extends ProviderIdentityPort {
  authenticate(): Promise<CallerIdentity | undefined> {
    return Promise.resolve(undefined);
  }
}

async function startApplication(
  environmentOverrides: Record<string, string> = {},
): Promise<INestApplication> {
  Object.assign(process.env, environmentOverrides);

  const testingModule = await Test.createTestingModule({
    imports: [RootModule],
  })
    .overrideProvider(ProviderIdentityPort)
    .useValue(new RejectingProviderIdentity())
    .compile();

  return testingModule.createNestApplication({ logger: false }).init();
}

describe('Health endpoints', () => {
  let application: INestApplication | undefined;

  beforeAll(async () => {
    const objectRelationalMapper = await createTestObjectRelationalMapper();

    await objectRelationalMapper.close(true);
  });

  beforeEach(() => {
    applyTestEnvironment();
  });

  afterEach(async () => {
    await application?.close();
    application = undefined;
    applyTestEnvironment();
  });

  it('answers liveness without credentials', async () => {
    application = await startApplication();

    await request(application.getHttpServer())
      .get('/health/live')
      .expect(200, { status: 'alive' });
  });

  it('answers ready without credentials when postgres and sqs are reachable', async () => {
    application = await startApplication();

    await request(application.getHttpServer())
      .get('/health/ready')
      .expect(200, {
        status: 'ready',
        dependencies: [
          { dependency: 'postgres', status: 'up' },
          { dependency: 'sqs', status: 'up' },
        ],
      });
  });

  it('answers service unavailable when a queue does not exist', async () => {
    application = await startApplication({
      WAGERING_EVENTS_QUEUE: 'missing-queue.fifo',
    });

    await request(application.getHttpServer())
      .get('/health/ready')
      .expect(503, {
        status: 'not_ready',
        dependencies: [
          { dependency: 'postgres', status: 'up' },
          {
            dependency: 'sqs',
            status: 'down',
            details: 'Unreachable queues: missing-queue.fifo',
          },
        ],
      });
  });

  it('answers service unavailable when postgres cannot be reached', async () => {
    application = await startApplication({ POSTGRES_PORT: '5999' });

    const response = await request(application.getHttpServer())
      .get('/health/ready')
      .expect(503);

    expect(response.body.status).toBe('not_ready');
    expect(response.body.dependencies[0].dependency).toBe('postgres');
    expect(response.body.dependencies[0].status).toBe('down');
    expect(response.body.dependencies[0].details).toBe('Check failed');
    expect(response.body.dependencies[1]).toEqual({
      dependency: 'sqs',
      status: 'up',
    });
  }, 15000);
});
