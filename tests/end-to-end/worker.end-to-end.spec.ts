import type { SQSClient } from '@aws-sdk/client-sqs';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { migrateTestDatabase } from '../support/migrated-test-database.js';
import {
  createTestQueueClient,
  TemporaryEventsQueue,
  TemporaryQueues,
  wagerTransactionRequested,
} from '../support/temporary-queues.js';
import { testEnvironment } from '../support/test-environment.js';
import { WageringTestApplication } from '../support/wagering-test-application.js';

let application: WageringTestApplication;
let client: SQSClient;
let queues: TemporaryQueues;
let eventsQueue: TemporaryEventsQueue;

type EventBody = Record<string, unknown> & {
  readonly data?: Record<string, unknown>;
};

beforeAll(async () => {
  await migrateTestDatabase();
  application = await WageringTestApplication.start();
  client = createTestQueueClient();
  queues = await TemporaryQueues.create(client, {
    maximumReceiveCount: 3,
    visibilityTimeoutSeconds: 5,
  });
  eventsQueue = await TemporaryEventsQueue.create(client);
});

afterAll(async () => {
  await queues.delete();
  await eventsQueue.delete();
  client.destroy();
  await application.stop();
});

const workerPort = 3291;
const workerUrl = `http://localhost:${String(workerPort)}`;

async function workerAnswer(path: string): Promise<Response> {
  return fetch(`${workerUrl}${path}`);
}

async function waitForWorkerHttp(): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      if ((await workerAnswer('/health/live')).ok) {
        return;
      }
    } catch {
      await Bun.sleep(100);
    }
  }
}

function jsonLinesOf(output: string): Record<string, unknown>[] {
  return output
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function startWorker(environment: Record<string, string> = {}) {
  return Bun.spawn(['bun', 'src/worker.ts'], {
    env: {
      ...process.env,
      ...testEnvironment,
      WAGER_TRANSACTIONS_QUEUE: queues.queueName,
      WAGER_TRANSACTIONS_DEAD_LETTER_QUEUE: queues.deadLetterQueueName,
      WAGERING_EVENTS_QUEUE: eventsQueue.queueName,
      SQS_WAIT_TIME_SECONDS: '1',
      SQS_RETRY_BASE_DELAY_SECONDS: '0',
      SQS_MAXIMUM_RECEIVE_COUNT: '3',
      OUTBOX_POLL_INTERVAL_MILLISECONDS: '100',
      WORKER_PORT: String(workerPort),
      LOG_LEVEL: 'info',
      ...environment,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
}

async function publishedEventTypesOf(walletId: string): Promise<string[]> {
  const eventTypes: string[] = [];

  for (let attempt = 0; attempt < 20 && eventTypes.length < 4; attempt += 1) {
    const messages = await eventsQueue.drain();
    const bodies = messages.map(
      (message) => JSON.parse(message.Body ?? '{}') as EventBody,
    );

    eventTypes.push(
      ...bodies
        .filter((body) => body.data?.['walletId'] === walletId)
        .map((body) => String(body['eventType'])),
    );
  }

  return eventTypes.sort((left, right) => left.localeCompare(right));
}

describe('Worker process', () => {
  it('consumes the queue and stops cleanly on SIGTERM', async () => {
    const wallet = await application.openWalletWith('100.00');
    const externalTransactionId = `transaction-${crypto.randomUUID()}`;

    const message = wagerTransactionRequested({
      providerId: 'provider-a',
      externalTransactionId,
      idempotencyKey: `provider-a:${externalTransactionId}`,
      playerId: wallet.playerId,
      walletId: wallet.id,
      roundId: 'round-1',
      gameId: 'fortune-chimp',
      kind: 'BET',
      money: { amount: '40.00', currency: 'BRL' },
    });

    await queues.send(message.body, wallet.id);

    const worker = startWorker();

    await waitForWorkerHttp();

    let balance = '';

    for (let attempt = 0; attempt < 100 && balance !== '60.00'; attempt += 1) {
      await Bun.sleep(100);
      balance = (await application.inspector.ledgerSummary(wallet.id)).balance;
    }

    const publishedEventTypes = await publishedEventTypesOf(wallet.id);
    const live = await workerAnswer('/health/live');
    const ready = await workerAnswer('/health/ready');
    const metrics = await (await workerAnswer('/metrics')).text();
    const stoppingAt = Date.now();

    worker.kill('SIGTERM');

    const exitCode = await worker.exited;

    const output = await new Response(worker.stdout).text();

    expect(balance).toBe('60.00');
    expect(publishedEventTypes).toEqual([
      'WagerTransactionProcessed',
      'WagerTransactionProcessed',
      'WalletBalanceChanged',
      'WalletBalanceChanged',
    ]);
    expect(exitCode).toBe(0);
    expect(output).toContain(
      'Received SIGTERM, finishing the messages in progress',
    );
    expect(output).toContain('Stopped');
    expect(Date.now() - stoppingAt).toBeLessThan(5_000);
    expect(await queues.pending()).toHaveLength(0);
    expect(live.status).toBe(200);
    expect(ready.status).toBe(200);
    expect(metrics).toContain(
      'wagering_transactions_total{channel="queue",kind="BET",status="PROCESSED"} 1',
    );
    expect(metrics).toContain('outbox_publication_lag_seconds_count');
    expect(metrics).toContain('outbox_pending_events');
    expect(metrics).toContain('process_cpu_user_seconds_total');

    const lines = jsonLinesOf(output);
    const submissionLog = lines.find(
      (line) => line['message'] === 'Wager transaction submitted',
    );

    expect(lines.length).toBeGreaterThan(0);
    expect(submissionLog).toMatchObject({
      level: 'info',
      messageId: message.messageId,
      correlationId: message.messageId,
      providerId: 'provider-a',
      walletId: wallet.id,
      channel: 'queue',
      status: 'PROCESSED',
    });
    expect(String(submissionLog?.['transactionId']).length).toBeGreaterThan(0);
    expect(output).not.toContain('40.00');
  }, 30_000);

  it.each([
    ['OUTBOX_LEASE_SECONDS', '0'],
    ['OUTBOX_LEASE_SECONDS', 'not-a-number'],
    ['OUTBOX_POLL_INTERVAL_MILLISECONDS', '5'],
    ['PENDING_REFERENCE_MAXIMUM_ATTEMPTS', '0'],
    ['PENDING_REFERENCE_MAXIMUM_DELAY_MILLISECONDS', '10'],
    ['PENDING_REFERENCE_LEASE_SECONDS', 'not-a-number'],
  ])(
    'refuses to start and explains the problem when %s is %s',
    async (variable, value) => {
      const worker = startWorker({ [variable]: value });

      const exitCode = await worker.exited;
      const output =
        (await new Response(worker.stdout).text()) +
        (await new Response(worker.stderr).text());

      expect(exitCode).not.toBe(0);
      expect(output).toContain('Invalid environment configuration');
      expect(output).toContain(variable);
    },
    30_000,
  );
});
