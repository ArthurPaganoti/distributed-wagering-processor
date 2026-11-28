import { mkdtempSync, writeFileSync } from 'node:fs';
import { cpus, release, tmpdir, totalmem, type } from 'node:os';
import { join } from 'node:path';
import {
  DeleteMessageBatchCommand,
  ReceiveMessageCommand,
  type SQSClient,
} from '@aws-sdk/client-sqs';
import { SQL, type Subprocess } from 'bun';
import { migrateTestDatabase } from '../support/migrated-test-database.js';
import {
  createTestQueueClient,
  TemporaryEventsQueue,
  TemporaryQueues,
  wagerTransactionRequested,
} from '../support/temporary-queues.js';
import { testEnvironment } from '../support/test-environment.js';
import {
  isCorrect,
  type ConcurrencyConflicts,
  type CorrectnessResult,
  type LoadEnvironment,
  type OutboxLag,
  type QueueResult,
  renderLoadTestReport,
} from './load-report.js';
import {
  type LatencySummary,
  type PhaseSummary,
  type RequestSample,
  summarizeLatencies,
  summarizePhase,
} from './load-statistics.js';

type Json = Record<string, unknown>;

interface LoadedWallet {
  readonly id: string;
  readonly playerId: string;
}

interface PhaseRequest {
  readonly path: string;
  readonly body: Json;
  readonly idempotencyKey: string;
}

const defaultPhaseSeconds = 15;
const defaultConcurrency = 32;
const defaultWallets = 200;
const defaultQueueMessages = 2_000;
const firstApiPort = 3301;
const apiPorts = [firstApiPort, 3302, 3303];
const workerPorts = [3311, 3312, 3313];
const walletOpeningBalance = '1000000.00';
const betAmount = '1.00';
const shareOfWinsInDistributedPhase = 0.2;
const shareOfReplaysInReplayPhase = 0.5;
const openingBatchSize = 25;
const reconciliationBatchSize = 50;
const queueSendConcurrency = 25;
const lockSamplingIntervalMilliseconds = 100;
const sqsBatchLimit = 10;
const eventsConsumerCount = 6;
const eventsConsumerWaitSeconds = 1;
const readinessTimeoutMilliseconds = 30_000;
const queueDrainTimeoutMilliseconds = 180_000;
const outboxDrainTimeoutMilliseconds = 120_000;
const pollIntervalMilliseconds = 250;
const bytesPerGigabyte = 1024 ** 3;
const millisecondsPerSecond = 1_000;
const networkFailureStatus = 0;
const conflictStatus = 409;
const unavailableStatus = 503;
const failedRunExitCode = 1;

function wholeNumberFromEnvironment(name: string, fallback: number): number {
  const value = Number(process.env[name]);

  return Number.isInteger(value) && value > 0 ? value : fallback;
}

const phaseSeconds = wholeNumberFromEnvironment(
  'LOAD_TEST_PHASE_SECONDS',
  defaultPhaseSeconds,
);
const concurrency = wholeNumberFromEnvironment(
  'LOAD_TEST_CONCURRENCY',
  defaultConcurrency,
);
const walletCount = wholeNumberFromEnvironment(
  'LOAD_TEST_WALLETS',
  defaultWallets,
);
const queueMessageCount = wholeNumberFromEnvironment(
  'LOAD_TEST_QUEUE_MESSAGES',
  defaultQueueMessages,
);

const database = new SQL({
  hostname: testEnvironment.POSTGRES_HOST,
  port: Number(testEnvironment.POSTGRES_PORT),
  username: testEnvironment.POSTGRES_USER,
  password: testEnvironment.POSTGRES_PASSWORD,
  database: testEnvironment.POSTGRES_DB,
});
const logDirectory = mkdtempSync(join(tmpdir(), 'wagering-load-'));
const processes: Subprocess[] = [];
let nextPortIndex = 0;

function unique(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

function nextApiPort(): number {
  const port = apiPorts[nextPortIndex % apiPorts.length] ?? firstApiPort;

  nextPortIndex += 1;

  return port;
}

function randomItemOf<Item>(items: readonly Item[]): Item {
  const item = items[Math.floor(Math.random() * items.length)];

  if (item === undefined) {
    throw new Error('there is nothing to pick from');
  }

  return item;
}

function spawn(
  entryPoint: string,
  logName: string,
  environment: Record<string, string>,
): Subprocess {
  const child = Bun.spawn(['bun', entryPoint], {
    env: {
      ...process.env,
      ...testEnvironment,
      LOG_LEVEL: 'warn',
      ...environment,
    },
    stdout: Bun.file(join(logDirectory, `${logName}.log`)),
    stderr: 'ignore',
  });

  processes.push(child);

  return child;
}

async function waitUntilReady(port: number): Promise<void> {
  const deadline = Date.now() + readinessTimeoutMilliseconds;

  while (Date.now() < deadline) {
    try {
      const answer = await fetch(
        `http://localhost:${String(port)}/health/ready`,
      );

      if (answer.ok) {
        return;
      }
    } catch {
      await Bun.sleep(pollIntervalMilliseconds);
    }

    await Bun.sleep(pollIntervalMilliseconds);
  }

  throw new Error(`the process on port ${String(port)} did not become ready`);
}

async function post(
  port: number,
  path: string,
  body: Json,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: Json }> {
  const answer = await fetch(`http://localhost:${String(port)}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const text = await answer.text();

  return {
    status: answer.status,
    body: text.length === 0 ? {} : (JSON.parse(text) as Json),
  };
}

async function openWallets(count: number): Promise<LoadedWallet[]> {
  const wallets: LoadedWallet[] = [];

  for (let start = 0; start < count; start += openingBatchSize) {
    const batchSize = Math.min(openingBatchSize, count - start);
    const opened = await Promise.all(
      Array.from({ length: batchSize }, async () => {
        const playerId = unique('player');
        const answer = await post(nextApiPort(), '/wallets', {
          playerId,
          initialBalance: { amount: walletOpeningBalance, currency: 'BRL' },
        });

        return { id: String(answer.body['id']), playerId };
      }),
    );

    wallets.push(...opened);
  }

  return wallets;
}

function transactionRequest(wallet: LoadedWallet, kind: string): PhaseRequest {
  const externalTransactionId = unique('load');

  return {
    path: '/wagering/transactions',
    idempotencyKey: `provider-a:${externalTransactionId}`,
    body: {
      providerId: 'provider-a',
      externalTransactionId,
      playerId: wallet.playerId,
      walletId: wallet.id,
      roundId: 'round-load',
      gameId: 'fortune-chimp',
      kind,
      money: { amount: betAmount, currency: 'BRL' },
    },
  };
}

async function runPhase(
  name: string,
  nextRequest: () => PhaseRequest,
  sentRequests: PhaseRequest[] = [],
): Promise<{ summary: PhaseSummary; samples: RequestSample[] }> {
  const samples: RequestSample[] = [];
  const startedAt = performance.now();
  const deadline = startedAt + phaseSeconds * millisecondsPerSecond;

  const client = async (): Promise<void> => {
    while (performance.now() < deadline) {
      const request = nextRequest();
      const requestStartedAt = performance.now();
      let status = networkFailureStatus;
      let idempotentReplay = false;

      try {
        const answer = await post(nextApiPort(), request.path, request.body, {
          'idempotency-key': request.idempotencyKey,
        });

        status = answer.status;
        idempotentReplay = answer.body['idempotentReplay'] === true;
      } catch {
        status = networkFailureStatus;
      }

      samples.push({
        status,
        latencyMilliseconds: performance.now() - requestStartedAt,
        idempotentReplay,
      });
      sentRequests.push(request);
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => client()));

  const summary = summarizePhase(name, samples, performance.now() - startedAt);

  console.log(
    `  ${name}: ${String(summary.requests)} requisições, ${summary.throughputPerSecond.toFixed(1)} por segundo, p95 ${summary.latency.p95.toFixed(1)} ms`,
  );

  return { summary, samples };
}

interface EventsConsumption {
  readonly consumed: number;
}

function startEventsConsumer(
  queueClient: SQSClient,
  queueUrl: string,
): () => Promise<EventsConsumption> {
  let running = true;
  let consumed = 0;

  const consumer = async (): Promise<void> => {
    while (running) {
      const answer = await queueClient.send(
        new ReceiveMessageCommand({
          QueueUrl: queueUrl,
          MaxNumberOfMessages: sqsBatchLimit,
          WaitTimeSeconds: eventsConsumerWaitSeconds,
        }),
      );
      const messages = answer.Messages ?? [];

      if (messages.length === 0) {
        continue;
      }

      await queueClient.send(
        new DeleteMessageBatchCommand({
          QueueUrl: queueUrl,
          Entries: messages.map((message, index) => ({
            Id: String(index),
            ReceiptHandle: message.ReceiptHandle,
          })),
        }),
      );
      consumed += messages.length;
    }
  };
  const consumers = Array.from({ length: eventsConsumerCount }, () =>
    consumer(),
  );

  return async () => {
    running = false;
    await Promise.all(consumers);

    return { consumed };
  };
}

interface LockSampling {
  readonly maximum: number;
  readonly mean: number;
}

function startLockSampler(): () => Promise<LockSampling> {
  const counts: number[] = [];
  let running = true;

  const sampling = (async () => {
    while (running) {
      const [row] = (await database.unsafe(
        "SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()",
      )) as { waiting: number }[];

      counts.push(row?.waiting ?? 0);
      await Bun.sleep(lockSamplingIntervalMilliseconds);
    }
  })();

  return async () => {
    running = false;
    await sampling;

    const total = counts.reduce((sum, count) => sum + count, 0);

    return {
      maximum: counts.reduce((highest, count) => Math.max(highest, count), 0),
      mean: counts.length > 0 ? total / counts.length : 0,
    };
  };
}

async function runQueuePhase(
  queues: TemporaryQueues,
  wallets: readonly LoadedWallet[],
): Promise<QueueResult> {
  const sentAt = new Map<string, number>();
  const messages = Array.from({ length: queueMessageCount }, () => {
    const wallet = randomItemOf(wallets);
    const externalTransactionId = unique('queued');
    const message = wagerTransactionRequested({
      providerId: 'provider-a',
      externalTransactionId,
      idempotencyKey: `provider-a:${externalTransactionId}`,
      playerId: wallet.playerId,
      walletId: wallet.id,
      roundId: 'round-load',
      gameId: 'fortune-chimp',
      kind: 'BET',
      money: { amount: betAmount, currency: 'BRL' },
    });

    return { ...message, groupId: wallet.id };
  });
  const startedAt = Date.now();
  let nextMessage = 0;

  const sender = async (): Promise<void> => {
    while (nextMessage < messages.length) {
      const message = messages[nextMessage];

      nextMessage += 1;

      if (message !== undefined) {
        sentAt.set(message.messageId, Date.now());
        await queues.send(message.body, message.groupId);
      }
    }
  };

  await Promise.all(
    Array.from({ length: queueSendConcurrency }, () => sender()),
  );

  const messageIds = messages.map((message) => message.messageId);
  const deadline = Date.now() + queueDrainTimeoutMilliseconds;
  let rows: { message_id: string; processed_at: Date }[] = [];

  while (Date.now() < deadline) {
    rows = (await database.unsafe(
      'SELECT message_id, processed_at FROM inbox_messages WHERE message_id = ANY($1) AND processed_at IS NOT NULL',
      [messageIds],
    )) as typeof rows;

    if (rows.length === messages.length) {
      break;
    }

    await Bun.sleep(pollIntervalMilliseconds);
  }

  const latencies = rows.map(
    (row) =>
      new Date(row.processed_at).getTime() - (sentAt.get(row.message_id) ?? 0),
  );
  const lastProcessedAt = rows.reduce(
    (latest, row) => Math.max(latest, new Date(row.processed_at).getTime()),
    startedAt,
  );
  const durationSeconds = (lastProcessedAt - startedAt) / millisecondsPerSecond;

  return {
    messages: messages.length,
    applied: rows.length,
    durationSeconds,
    throughputPerSecond:
      durationSeconds > 0 ? rows.length / durationSeconds : 0,
    latency: summarizeLatencies(latencies),
  };
}

async function measureOutboxLag(
  runStartedAt: Date,
): Promise<Omit<OutboxLag, 'consumedByDownstream'>> {
  const deadline = Date.now() + outboxDrainTimeoutMilliseconds;

  while (Date.now() < deadline) {
    const [pending] = (await database.unsafe(
      'SELECT count(*)::int AS total FROM outbox_messages WHERE published_at IS NULL AND occurred_at >= $1',
      [runStartedAt],
    )) as { total: number }[];

    if ((pending?.total ?? 0) === 0) {
      break;
    }

    await Bun.sleep(pollIntervalMilliseconds);
  }

  const [row] = (await database.unsafe(
    `SELECT
       count(*) FILTER (WHERE published_at IS NOT NULL)::int AS published,
       count(*) FILTER (WHERE published_at IS NULL)::int AS pending,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY lag) AS p50,
       percentile_cont(0.95) WITHIN GROUP (ORDER BY lag) AS p95,
       percentile_cont(0.99) WITHIN GROUP (ORDER BY lag) AS p99,
       max(lag) AS maximum,
       avg(lag) AS mean
     FROM (
       SELECT published_at, EXTRACT(EPOCH FROM published_at - occurred_at) * 1000 AS lag
       FROM outbox_messages
       WHERE occurred_at >= $1
     ) events`,
    [runStartedAt],
  )) as {
    published: number;
    pending: number;
    p50: number | null;
    p95: number | null;
    p99: number | null;
    maximum: number | null;
    mean: number | null;
  }[];

  const latency: LatencySummary = {
    count: row?.published ?? 0,
    p50: Number(row?.p50 ?? 0),
    p95: Number(row?.p95 ?? 0),
    p99: Number(row?.p99 ?? 0),
    maximum: Number(row?.maximum ?? 0),
    mean: Number(row?.mean ?? 0),
  };

  return {
    events: (row?.published ?? 0) + (row?.pending ?? 0),
    pendingAtEnd: row?.pending ?? 0,
    latency,
  };
}

async function lockConflictsCounted(): Promise<number> {
  const ports = [...apiPorts, ...workerPorts];
  const texts = await Promise.all(
    ports.map(async (port) =>
      (await fetch(`http://localhost:${String(port)}/metrics`)).text(),
    ),
  );

  return texts
    .flatMap((text) => text.split('\n'))
    .filter((line) => line.startsWith('wagering_lock_conflicts_total{'))
    .reduce((sum, line) => sum + Number(line.split(' ').at(-1)), 0);
}

async function checkCorrectness(
  wallets: readonly LoadedWallet[],
): Promise<CorrectnessResult> {
  let divergentWallets = 0;

  for (
    let start = 0;
    start < wallets.length;
    start += reconciliationBatchSize
  ) {
    const answers = await Promise.all(
      wallets
        .slice(start, start + reconciliationBatchSize)
        .map((wallet) =>
          post(nextApiPort(), `/wallets/${wallet.id}/reconciliation`, {}),
        ),
    );

    divergentWallets += answers.filter(
      (answer) => answer.body['consistent'] !== true,
    ).length;
  }

  const [row] = (await database.unsafe(`
    SELECT
      (SELECT count(*)::int FROM wallets wallet
        WHERE wallet.balance <> COALESCE((
          SELECT SUM(CASE entry.direction WHEN 'CREDIT' THEN entry.amount ELSE -entry.amount END)
          FROM wallet_ledger_entries entry WHERE entry.wallet_id = wallet.id), 0)) AS ledger_mismatches,
      (SELECT count(*)::int FROM wallets WHERE balance < 0) AS negative_balances,
      (SELECT count(*)::int FROM (
        SELECT transaction_id FROM wallet_ledger_entries
        GROUP BY transaction_id HAVING count(*) > 1) repeated) AS repeated_entries
  `)) as {
    ledger_mismatches: number;
    negative_balances: number;
    repeated_entries: number;
  }[];

  return {
    walletsReconciled: wallets.length,
    divergentWallets,
    ledgerMismatches: row?.ledger_mismatches ?? 0,
    negativeBalances: row?.negative_balances ?? 0,
    transactionsWithSeveralEntries: row?.repeated_entries ?? 0,
  };
}

async function describeEnvironment(startedAt: Date): Promise<LoadEnvironment> {
  const [versionRow] = (await database.unsafe('SHOW server_version')) as {
    server_version: string;
  }[];
  const [firstCpu] = cpus();

  return {
    startedAt: startedAt.toISOString(),
    operatingSystem: `${type()} ${release()}`,
    cpuModel: firstCpu?.model ?? 'unknown',
    cpuCores: cpus().length,
    memoryGigabytes: totalmem() / bytesPerGigabyte,
    bunVersion: Bun.version,
    postgresVersion: versionRow?.server_version ?? 'unknown',
    apiInstances: apiPorts.length,
    workers: workerPorts.length,
    concurrency,
    phaseDurationSeconds: phaseSeconds,
    wallets: walletCount,
    queueMessages: queueMessageCount,
  };
}

function countStatus(
  samples: readonly RequestSample[],
  status: number,
): number {
  return samples.filter((sample) => sample.status === status).length;
}

async function stopProcesses(): Promise<void> {
  for (const child of processes) {
    child.kill('SIGTERM');
  }

  await Promise.all(processes.map((child) => child.exited));
}

async function main(): Promise<void> {
  const queueClient = createTestQueueClient();
  let queues: TemporaryQueues | undefined;
  let eventsQueue: TemporaryEventsQueue | undefined;

  try {
    console.log('Preparando o banco de testes, as filas e os processos...');
    await migrateTestDatabase();
    queues = await TemporaryQueues.create(queueClient, {
      maximumReceiveCount: 5,
      visibilityTimeoutSeconds: 30,
    });
    eventsQueue = await TemporaryEventsQueue.create(queueClient);

    for (const port of apiPorts) {
      spawn('src/main.ts', `api-${String(port)}`, { PORT: String(port) });
    }

    for (const port of workerPorts) {
      spawn('src/worker.ts', `worker-${String(port)}`, {
        WORKER_PORT: String(port),
        WAGER_TRANSACTIONS_QUEUE: queues.queueName,
        WAGER_TRANSACTIONS_DEAD_LETTER_QUEUE: queues.deadLetterQueueName,
        WAGERING_EVENTS_QUEUE: eventsQueue.queueName,
        SQS_WAIT_TIME_SECONDS: '1',
      });
    }

    await Promise.all(
      [...apiPorts, ...workerPorts].map((port) => waitUntilReady(port)),
    );

    const runStartedAt = new Date();
    const environment = await describeEnvironment(runStartedAt);

    console.log(`Abrindo ${String(walletCount)} wallets...`);

    const wallets = await openWallets(walletCount);
    const [hotWallet] = await openWallets(1);

    if (hotWallet === undefined) {
      throw new Error('the hot wallet was not opened');
    }

    console.log('Rodando as fases...');

    const stopLockSampler = startLockSampler();
    const stopEventsConsumer = startEventsConsumer(
      queueClient,
      eventsQueue.queueUrl,
    );
    const distributedRequests: PhaseRequest[] = [];
    const distributed = await runPhase(
      'Wallets distribuídas',
      () =>
        transactionRequest(
          randomItemOf(wallets),
          Math.random() < shareOfWinsInDistributedPhase ? 'WIN' : 'BET',
        ),
      distributedRequests,
    );
    const hot = await runPhase('Wallet quente', () =>
      transactionRequest(hotWallet, 'BET'),
    );
    const replays = await runPhase('Replays e pedidos novos', () =>
      Math.random() < shareOfReplaysInReplayPhase
        ? randomItemOf(distributedRequests)
        : transactionRequest(randomItemOf(wallets), 'BET'),
    );

    console.log(
      `Mandando ${String(queueMessageCount)} mensagens para a fila...`,
    );

    const queue = await runQueuePhase(queues, wallets);
    const locks = await stopLockSampler();

    console.log('Esperando a outbox e conferindo a correção...');

    const outboxLag = await measureOutboxLag(runStartedAt);
    const eventsConsumption = await stopEventsConsumer();
    const allSamples = [distributed, hot, replays].flatMap(
      (phase) => phase.samples,
    );
    const conflicts: ConcurrencyConflicts = {
      lockConflicts: await lockConflictsCounted(),
      conflictResponses: countStatus(allSamples, conflictStatus),
      unavailableResponses: countStatus(allSamples, unavailableStatus),
      maximumSessionsWaitingForLock: locks.maximum,
      meanSessionsWaitingForLock: locks.mean,
    };
    const correctness = await checkCorrectness([...wallets, hotWallet]);
    const report = renderLoadTestReport({
      environment,
      phases: [distributed.summary, hot.summary, replays.summary],
      queue,
      conflicts,
      outboxLag: {
        ...outboxLag,
        consumedByDownstream: eventsConsumption.consumed,
      },
      correctness,
    });
    const reportPath =
      process.env['LOAD_TEST_REPORT'] ??
      join(logDirectory, 'load-test-report.md');

    writeFileSync(reportPath, report);
    console.log('');
    console.log(report);
    console.log(`Relatório salvo em ${reportPath}`);

    const isComplete = queue.applied === queue.messages;

    if (!isCorrect(correctness) || !isComplete) {
      process.exitCode = failedRunExitCode;
    }
  } finally {
    await stopProcesses();
    await queues?.delete();
    await eventsQueue?.delete();
    queueClient.destroy();
    await database.close();
  }
}

await main();
