import type { SQSClient } from '@aws-sdk/client-sqs';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { migrateTestDatabase } from '../support/migrated-test-database.js';
import {
  createTestQueueClient,
  TemporaryQueues,
  wagerTransactionRequested,
} from '../support/temporary-queues.js';
import { testEnvironment } from '../support/test-environment.js';
import { WageringTestApplication } from '../support/wagering-test-application.js';

let application: WageringTestApplication;
let client: SQSClient;
let queues: TemporaryQueues;

beforeAll(async () => {
  await migrateTestDatabase();
  application = await WageringTestApplication.start();
  client = createTestQueueClient();
  queues = await TemporaryQueues.create(client, {
    maximumReceiveCount: 3,
    visibilityTimeoutSeconds: 5,
  });
});

afterAll(async () => {
  await queues.delete();
  client.destroy();
  await application.stop();
});

function startWorker() {
  return Bun.spawn(['bun', 'src/worker.ts'], {
    env: {
      ...process.env,
      ...testEnvironment,
      WAGER_TRANSACTIONS_QUEUE: queues.queueName,
      WAGER_TRANSACTIONS_DEAD_LETTER_QUEUE: queues.deadLetterQueueName,
      SQS_WAIT_TIME_SECONDS: '1',
      SQS_RETRY_BASE_DELAY_SECONDS: '0',
      SQS_MAXIMUM_RECEIVE_COUNT: '3',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
}

describe('Worker process', () => {
  it('consumes the queue and stops cleanly on SIGTERM', async () => {
    const wallet = await application.openWalletWith('100.00');
    const externalTransactionId = `transaction-${crypto.randomUUID()}`;

    await queues.send(
      wagerTransactionRequested({
        providerId: 'provider-a',
        externalTransactionId,
        idempotencyKey: `provider-a:${externalTransactionId}`,
        playerId: wallet.playerId,
        walletId: wallet.id,
        roundId: 'round-1',
        gameId: 'fortune-chimp',
        kind: 'BET',
        money: { amount: '40.00', currency: 'BRL' },
      }).body,
      wallet.id,
    );

    const worker = startWorker();

    let balance = '';

    for (let attempt = 0; attempt < 100 && balance !== '60.00'; attempt += 1) {
      await Bun.sleep(100);
      balance = (await application.inspector.ledgerSummary(wallet.id)).balance;
    }

    const stoppingAt = Date.now();

    worker.kill('SIGTERM');

    const exitCode = await worker.exited;

    const output = await new Response(worker.stdout).text();

    expect(balance).toBe('60.00');
    expect(exitCode).toBe(0);
    expect(output).toContain(
      'Received SIGTERM, finishing the messages in progress',
    );
    expect(output).toContain('Stopped');
    expect(Date.now() - stoppingAt).toBeLessThan(5_000);
    expect(await queues.pending()).toHaveLength(0);
  }, 30_000);
});
