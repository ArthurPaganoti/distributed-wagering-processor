import { MikroORM } from '@mikro-orm/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { AwsConfiguration } from '../../../infrastructure/configuration/aws/aws-configuration.js';
import { DatabaseConfiguration } from '../../../infrastructure/configuration/database/database-configuration.js';
import { DatabaseHealthCheck } from '../../../infrastructure/database/database-health-check.js';
import { createMikroOrmOptions } from '../../../infrastructure/database/mikro-orm.options.js';
import { createQueueClient } from '../../../infrastructure/messaging/create-queue-client.js';
import { QueueHealthCheck } from '../../../infrastructure/messaging/queue-health-check.js';
import { CheckReadinessUseCase } from '../../../src/modules/operations/application/use-cases/check-readiness/check-readiness.use-case.js';
import { createTestObjectRelationalMapper } from '../../support/test-database.js';
import { testEnvironment } from '../../support/test-environment.js';

const closedPort = '5999';

describe('Dependency health checks', () => {
  const awsConfiguration = AwsConfiguration.fromEnvironment(testEnvironment);
  const queueClient = createQueueClient(awsConfiguration);
  const existingQueues = [
    awsConfiguration.queues.wagerTransactions,
    awsConfiguration.queues.wagerTransactionsDeadLetter,
    awsConfiguration.queues.wageringEvents,
  ];
  let objectRelationalMapper: MikroORM;
  let unreachableObjectRelationalMapper: MikroORM;

  beforeAll(async () => {
    objectRelationalMapper = await createTestObjectRelationalMapper();
    unreachableObjectRelationalMapper = await MikroORM.init(
      createMikroOrmOptions(
        DatabaseConfiguration.fromEnvironment({
          ...testEnvironment,
          POSTGRES_PORT: closedPort,
        }),
      ),
    );
  });

  afterAll(async () => {
    await objectRelationalMapper.close(true);
    await unreachableObjectRelationalMapper.close(true);
    queueClient.destroy();
  });

  describe('DatabaseHealthCheck', () => {
    it('reports postgres as healthy when it answers a query', async () => {
      const report = await new DatabaseHealthCheck(
        objectRelationalMapper,
      ).check();

      expect(report).toEqual({
        dependency: 'postgres',
        healthy: true,
        details: undefined,
      });
    });

    it('reports postgres as unhealthy when the connection is refused', async () => {
      const readiness = await new CheckReadinessUseCase([
        new DatabaseHealthCheck(unreachableObjectRelationalMapper),
      ]).execute();

      expect(readiness.ready).toBe(false);
      expect(readiness.dependencies[0]?.dependency).toBe('postgres');
      expect(readiness.dependencies[0]?.healthy).toBe(false);
      expect(readiness.dependencies[0]?.details).toBe('Check failed');
    }, 10000);
  });

  describe('QueueHealthCheck', () => {
    it('reports sqs as healthy when every queue exists', async () => {
      const report = await new QueueHealthCheck(
        queueClient,
        existingQueues,
      ).check();

      expect(report).toEqual({
        dependency: 'sqs',
        healthy: true,
        details: undefined,
      });
    });

    it('reports sqs as unhealthy and names the queues that do not exist', async () => {
      const report = await new QueueHealthCheck(queueClient, [
        ...existingQueues,
        'missing-queue.fifo',
        'another-missing-queue.fifo',
      ]).check();

      expect(report).toEqual({
        dependency: 'sqs',
        healthy: false,
        details:
          'Unreachable queues: missing-queue.fifo, another-missing-queue.fifo',
      });
    });
  });
});
