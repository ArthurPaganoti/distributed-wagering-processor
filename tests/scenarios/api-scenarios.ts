import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SQSClient } from '@aws-sdk/client-sqs';
import { SQL, type Subprocess } from 'bun';
import { migrateTestDatabase } from '../support/migrated-test-database.js';
import {
  createTestQueueClient,
  TemporaryEventsQueue,
  TemporaryQueues,
  wagerTransactionRequested,
} from '../support/temporary-queues.js';
import { testEnvironment } from '../support/test-environment.js';

type Json = Record<string, unknown>;

const processLogDirectory = mkdtempSync(join(tmpdir(), 'wagering-scenarios-'));
const firstWorkerPort = 3201;
const workerPorts = new Map<Subprocess, number>();
const workerLogFiles = new Map<Subprocess, string>();
const instanceLogFiles = new Map<number, string>();
let nextLogNumber = 0;
let nextWorkerPort = firstWorkerPort;

function nextLogFile(kind: string): string {
  nextLogNumber += 1;

  return join(processLogDirectory, `${kind}-${String(nextLogNumber)}.log`);
}

interface ApiAnswer {
  readonly status: number;
  readonly body: Json;
  readonly headers: Headers;
}

interface RequestOptions {
  readonly body?: unknown;
  readonly rawBody?: string;
  readonly headers?: Record<string, string>;
}

const instancePorts = [3101, 3102, 3103];
const unreachableDatabasePort = '5999';
const brokenInstancePort = 3104;

const database = new SQL({
  hostname: testEnvironment.POSTGRES_HOST,
  port: Number(testEnvironment.POSTGRES_PORT),
  username: testEnvironment.POSTGRES_USER,
  password: testEnvironment.POSTGRES_PASSWORD,
  database: testEnvironment.POSTGRES_DB,
});

const results: { name: string; failures: string[] }[] = [];
let currentFailures: string[] = [];
let instances: Subprocess[] = [];
let workers: Subprocess[] = [];
let queueClient: SQSClient | undefined;
let scenarioQueues: TemporaryQueues | undefined;
let scenarioEventsQueue: TemporaryEventsQueue | undefined;
const workerCount = 3;
const scenarioVisibilityTimeoutSeconds = 3;
const scenarioOutboxLeaseSeconds = 2;
const scenarioOutboxPollIntervalMilliseconds = 100;
const longLeaseSeconds = 60;
const scenarioPendingReferenceMaximumAttempts = 5;
const largestBalance = '999999999999999999.99';
const reconciliationBatchSize = 50;
let nextInstance = 0;

function check(condition: boolean, description: string): void {
  if (!condition) {
    currentFailures.push(description);
  }
}

function equal(actual: unknown, expected: unknown, description: string): void {
  const same = JSON.stringify(actual) === JSON.stringify(expected);

  check(
    same,
    `${description}: esperado ${JSON.stringify(expected)}, veio ${JSON.stringify(actual)}`,
  );
}

async function scenario(
  name: string,
  work: () => Promise<void>,
): Promise<void> {
  currentFailures = [];

  try {
    await work();
  } catch (error) {
    currentFailures.push(`erro inesperado: ${String(error)}`);
  }

  results.push({ name, failures: currentFailures });

  const mark = currentFailures.length === 0 ? 'ok    ' : 'FALHOU';

  console.log(`${mark} ${name}`);

  for (const failure of currentFailures) {
    console.log(`         ${failure}`);
  }
}

function instancePort(): number {
  const port = instancePorts[nextInstance % instancePorts.length] ?? 3101;

  nextInstance += 1;

  return port;
}

async function call(
  method: string,
  path: string,
  options: RequestOptions = {},
  port = instancePort(),
): Promise<ApiAnswer> {
  const headers: Record<string, string> = { ...options.headers };
  let body: string | undefined;

  if (options.rawBody !== undefined) {
    body = options.rawBody;
    headers['content-type'] ??= 'application/json';
  } else if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers['content-type'] ??= 'application/json';
  }

  const response = await fetch(`http://localhost:${String(port)}${path}`, {
    method,
    headers,
    body,
  });
  const text = await response.text();

  return {
    status: response.status,
    body: text.length === 0 ? {} : (JSON.parse(text) as Json),
    headers: response.headers,
  };
}

function money(amount: string, currency = 'BRL') {
  return { amount, currency };
}

function unique(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

interface TestWallet {
  readonly id: string;
  readonly playerId: string;
}

async function openWallet(
  amount: string,
  currency = 'BRL',
): Promise<TestWallet> {
  const playerId = unique('player');
  const answer = await call('POST', '/wallets', {
    body: { playerId, initialBalance: money(amount, currency) },
  });

  if (answer.status !== 201) {
    throw new Error(`could not open a wallet: ${JSON.stringify(answer.body)}`);
  }

  return { id: String(answer.body['id']), playerId };
}

interface Operation {
  readonly kind: string;
  readonly amount: string;
  readonly externalTransactionId?: string;
  readonly reference?: string;
  readonly roundId?: string;
  readonly currency?: string;
  readonly playerId?: string;
  readonly walletId?: string;
  readonly providerId?: string;
  readonly idempotencyKey?: string;
}

function operationBody(wallet: TestWallet, operation: Operation): Json {
  const body: Json = {
    providerId: operation.providerId ?? 'provider-a',
    externalTransactionId:
      operation.externalTransactionId ?? unique('transaction'),
    playerId: operation.playerId ?? wallet.playerId,
    walletId: operation.walletId ?? wallet.id,
    roundId: operation.roundId ?? 'round-1',
    gameId: 'fortune-chimp',
    kind: operation.kind,
    money: money(operation.amount, operation.currency),
  };

  if (operation.reference !== undefined) {
    return { ...body, referenceExternalTransactionId: operation.reference };
  }

  return body;
}

const connectionResetCode = 'ECONNRESET';

function isConnectionReset(error: unknown): boolean {
  return error instanceof Error && error.message.includes(connectionResetCode);
}

async function retryingConnectionReset<T>(
  request: () => Promise<T>,
): Promise<T> {
  try {
    return await request();
  } catch (error) {
    if (!isConnectionReset(error)) {
      throw error;
    }

    return request();
  }
}

async function submit(
  wallet: TestWallet,
  operation: Operation,
  port?: number,
): Promise<ApiAnswer & { externalTransactionId: string }> {
  const body = operationBody(wallet, operation);
  const externalTransactionId = String(body['externalTransactionId']);
  const request = () =>
    call(
      'POST',
      '/wagering/transactions',
      {
        body,
        headers: {
          'idempotency-key':
            operation.idempotencyKey ??
            `${String(body['providerId'])}:${externalTransactionId}`,
        },
      },
      port,
    );
  const answer = await retryingConnectionReset(request);

  return { ...answer, externalTransactionId };
}

async function balanceOf(wallet: TestWallet): Promise<string> {
  const answer = await call('GET', `/wallets/${wallet.id}`);

  return String((answer.body['balance'] as Json | undefined)?.['amount']);
}

async function ledgerCounts(walletId: string) {
  const [row] = (await database.unsafe(
    `SELECT count(*) FILTER (WHERE direction = 'DEBIT')::int AS debits,
            count(*) FILTER (WHERE direction = 'CREDIT')::int AS credits
     FROM wallet_ledger_entries WHERE wallet_id = $1`,
    [walletId],
  )) as { debits: number; credits: number }[];

  return row ?? { debits: 0, credits: 0 };
}

async function countRows(table: string): Promise<number> {
  const [row] = (await database.unsafe(
    `SELECT count(*)::int AS total FROM ${table}`,
  )) as { total: number }[];

  return row?.total ?? 0;
}

async function waitUntilReady(
  port: number,
  expectedStatus = 200,
): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(
        `http://localhost:${String(port)}/health/live`,
      );

      if (response.status === 200) {
        const ready = await fetch(
          `http://localhost:${String(port)}/health/ready`,
        );

        if (ready.status === expectedStatus) {
          return;
        }
      }
    } catch {
      await Bun.sleep(100);
      continue;
    }

    await Bun.sleep(100);
  }

  throw new Error(`the api on port ${String(port)} did not start`);
}

function startInstance(
  port: number,
  overrides: Record<string, string> = {},
): Subprocess {
  const logFile = nextLogFile('api');

  instanceLogFiles.set(port, logFile);

  return Bun.spawn(['bun', 'src/main.ts'], {
    env: {
      ...process.env,
      ...testEnvironment,
      PORT: String(port),
      LOG_LEVEL: 'info',
      ...overrides,
    },
    stdout: Bun.file(logFile),
    stderr: 'ignore',
  });
}

async function startInstances(): Promise<void> {
  instances = instancePorts.map((port) => startInstance(port));
  await Promise.all(instancePorts.map((port) => waitUntilReady(port)));
}

async function stopInstances(): Promise<void> {
  for (const instance of instances) {
    instance.kill('SIGTERM');
  }

  await Promise.all(instances.map((instance) => instance.exited));
  instances = [];
}

async function healthScenarios(): Promise<void> {
  await scenario(
    'health: as três instâncias respondem live e ready sem autenticação',
    async () => {
      for (const port of instancePorts) {
        equal(
          (await call('GET', '/health/live', {}, port)).status,
          200,
          `live na porta ${String(port)}`,
        );

        const ready = await call('GET', '/health/ready', {}, port);

        equal(ready.status, 200, `ready na porta ${String(port)}`);
        equal(ready.body['status'], 'ready', 'status do ready');
      }
    },
  );

  await scenario(
    'correlation id: devolve o que veio e gera um quando não vem',
    async () => {
      const sent = await call('GET', '/health/live', {
        headers: { 'x-correlation-id': 'meu-pedido-1' },
      });

      equal(
        sent.headers.get('x-correlation-id'),
        'meu-pedido-1',
        'header devolvido',
      );

      const generated = await call('GET', '/health/live');

      check(
        (generated.headers.get('x-correlation-id') ?? '').length > 0,
        'gera um correlation id',
      );
    },
  );

  await scenario(
    'rota inexistente responde 404 com código estável',
    async () => {
      const answer = await call('GET', '/nao-existe');

      equal(answer.status, 404, 'status');
      equal(answer.body['code'], 'ROUTE_NOT_FOUND', 'código');
    },
  );
}

async function walletScenarios(): Promise<void> {
  await scenario(
    'abrir wallet com saldo grava OPENING, lançamento CREDIT e eventos juntos',
    async () => {
      const playerId = unique('player');
      const answer = await call('POST', '/wallets', {
        body: { playerId, initialBalance: money('1000.00') },
        headers: { 'x-correlation-id': 'abertura-1' },
      });

      equal(answer.status, 201, 'status');
      equal(answer.body['playerId'], playerId, 'jogador');
      equal(answer.body['balance'], money('1000.00'), 'saldo como texto');
      equal(answer.body['version'], 1, 'versão inicial');

      const walletId = String(answer.body['id']);
      const openings = await database.unsafe(
        `SELECT status, amount::text AS amount FROM wager_transactions WHERE wallet_id = $1 AND kind = 'OPENING'`,
        [walletId],
      );

      equal(
        openings,
        [{ status: 'PROCESSED', amount: '1000.00' }],
        'transação OPENING',
      );
      equal(
        await ledgerCounts(walletId),
        { debits: 0, credits: 1 },
        'lançamentos',
      );

      const events = (await database.unsafe(
        `SELECT event_type, payload ->> 'correlationId' AS correlation FROM outbox_messages
       WHERE aggregate_id = $1 OR aggregate_id IN (SELECT id FROM wager_transactions WHERE wallet_id = $1)
       ORDER BY event_type`,
        [walletId],
      )) as { event_type: string; correlation: string }[];

      equal(
        events.map((event) => event.event_type),
        ['WagerTransactionProcessed', 'WalletBalanceChanged'],
        'eventos na outbox',
      );
      check(
        events.every((event) => event.correlation === 'abertura-1'),
        'eventos com o correlation id do pedido',
      );
    },
  );

  await scenario(
    'abrir wallet com saldo zero não cria transação nem lançamento',
    async () => {
      const wallet = await openWallet('0.00');

      equal(
        await ledgerCounts(wallet.id),
        { debits: 0, credits: 0 },
        'lançamentos',
      );

      const openings = await database.unsafe(
        'SELECT 1 FROM wager_transactions WHERE wallet_id = $1',
        [wallet.id],
      );

      equal(openings.length, 0, 'transações');
    },
  );

  await scenario(
    'wallet duplicada para o mesmo jogador e moeda é conflito; outra moeda é aceita',
    async () => {
      const wallet = await openWallet('10.00');
      const duplicate = await call('POST', '/wallets', {
        body: { playerId: wallet.playerId, initialBalance: money('5.00') },
      });

      equal(duplicate.status, 409, 'status da duplicada');
      equal(duplicate.body['code'], 'WALLET_ALREADY_EXISTS', 'código');

      const otherCurrency = await call('POST', '/wallets', {
        body: {
          playerId: wallet.playerId,
          initialBalance: money('5.00', 'USD'),
        },
      });

      equal(otherCurrency.status, 201, 'wallet em USD');
    },
  );

  await scenario(
    'a mesma wallet criada 10 vezes ao mesmo tempo nas três instâncias: só uma entra',
    async () => {
      const playerId = unique('player');
      const answers = await Promise.all(
        Array.from({ length: 10 }, () =>
          call('POST', '/wallets', {
            body: { playerId, initialBalance: money('50.00') },
          }),
        ),
      );

      equal(
        answers.filter((answer) => answer.status === 201).length,
        1,
        'criadas',
      );
      equal(
        answers.filter((answer) => answer.status === 409).length,
        9,
        'conflitos',
      );

      const rows = await database.unsafe(
        'SELECT 1 FROM wallets WHERE player_id = $1',
        [playerId],
      );

      equal(rows.length, 1, 'wallets no banco');
    },
  );

  const invalidWalletBodies: [string, unknown, string][] = [
    [
      'valor como número',
      { playerId: 'p', initialBalance: { amount: 1000, currency: 'BRL' } },
      'INVALID_REQUEST',
    ],
    [
      'valor negativo',
      { playerId: 'p', initialBalance: money('-1.00') },
      'INVALID_AMOUNT',
    ],
    [
      'três casas decimais',
      { playerId: 'p', initialBalance: money('1.001') },
      'INVALID_AMOUNT',
    ],
    [
      'notação científica',
      { playerId: 'p', initialBalance: money('1e3') },
      'INVALID_AMOUNT',
    ],
    ['NaN', { playerId: 'p', initialBalance: money('NaN') }, 'INVALID_AMOUNT'],
    [
      'Infinity',
      { playerId: 'p', initialBalance: money('Infinity') },
      'INVALID_AMOUNT',
    ],
    [
      'valor vazio',
      { playerId: 'p', initialBalance: money('') },
      'INVALID_AMOUNT',
    ],
    [
      'mais de 18 dígitos inteiros',
      { playerId: 'p', initialBalance: money('1000000000000000000.00') },
      'INVALID_AMOUNT',
    ],
    [
      'moeda minúscula',
      { playerId: 'p', initialBalance: money('1.00', 'brl') },
      'INVALID_CURRENCY',
    ],
    ['sem saldo inicial', { playerId: 'p' }, 'INVALID_REQUEST'],
    [
      'jogador vazio',
      { playerId: '', initialBalance: money('1.00') },
      'INVALID_REQUEST',
    ],
    [
      'campo a mais',
      { playerId: 'p', initialBalance: money('1.00'), extra: true },
      'INVALID_REQUEST',
    ],
  ];

  for (const [description, body, code] of invalidWalletBodies) {
    await scenario(
      `abrir wallet recusa ${description} com 400 ${code}`,
      async () => {
        const walletsBefore = await countRows('wallets');
        const answer = await call('POST', '/wallets', { body });

        equal(answer.status, 400, 'status');
        equal(answer.body['code'], code, 'código');
        equal(
          await countRows('wallets'),
          walletsBefore,
          'nenhuma wallet gravada',
        );
      },
    );
  }

  await scenario('JSON malformado responde 400 INVALID_REQUEST', async () => {
    const answer = await call('POST', '/wallets', { rawBody: '{"playerId":' });

    equal(answer.status, 400, 'status');
    equal(answer.body['code'], 'INVALID_REQUEST', 'código');
  });

  await scenario(
    'consultar wallet: existente, inexistente e id que não é UUID',
    async () => {
      const wallet = await openWallet('42.00');
      const found = await call('GET', `/wallets/${wallet.id}`);

      equal(found.status, 200, 'existente');
      equal(
        found.body,
        {
          id: wallet.id,
          playerId: wallet.playerId,
          balance: money('42.00'),
          version: 1,
        },
        'corpo',
      );

      const missing = await call('GET', `/wallets/${crypto.randomUUID()}`);

      equal(missing.status, 404, 'inexistente');
      equal(missing.body['code'], 'WALLET_NOT_FOUND', 'código');

      const invalid = await call('GET', '/wallets/abc');

      equal(invalid.status, 400, 'id inválido');
    },
  );
}

async function submissionScenarios(): Promise<void> {
  await scenario(
    'BET processada responde 200 com o saldo, e o replay devolve a mesma resposta',
    async () => {
      const wallet = await openWallet('1000.00');
      const operation = {
        kind: 'BET',
        amount: '25.00',
        externalTransactionId: unique('bet'),
      };
      const first = await submit(wallet, operation);

      equal(first.status, 200, 'status');
      equal(first.body['status'], 'PROCESSED', 'estado');
      equal(first.body['balance'], money('975.00'), 'saldo');
      equal(first.body['idempotentReplay'], false, 'não é replay');

      for (const port of instancePorts) {
        const replay = await submit(wallet, operation, port);

        equal(replay.status, 200, `replay na porta ${String(port)}`);
        equal(
          replay.body,
          { ...first.body, idempotentReplay: true },
          'mesma resposta',
        );
      }

      equal(
        await ledgerCounts(wallet.id),
        { debits: 1, credits: 1 },
        'um débito só',
      );
    },
  );

  await scenario(
    'replay devolve o saldo do momento original, não o atual',
    async () => {
      const wallet = await openWallet('100.00');
      const bet = {
        kind: 'BET',
        amount: '30.00',
        externalTransactionId: unique('bet'),
      };

      await submit(wallet, bet);
      await submit(wallet, { kind: 'WIN', amount: '50.00' });

      const replay = await submit(wallet, bet);

      equal(replay.body['balance'], money('70.00'), 'saldo do replay');
      equal(await balanceOf(wallet), '120.00', 'saldo atual');
    },
  );

  await scenario(
    'mesma idempotency key com payload diferente é conflito 409, não replay',
    async () => {
      const wallet = await openWallet('100.00');
      const externalTransactionId = unique('bet');

      await submit(wallet, {
        kind: 'BET',
        amount: '10.00',
        externalTransactionId,
      });

      const conflict = await submit(wallet, {
        kind: 'BET',
        amount: '11.00',
        externalTransactionId,
      });

      equal(conflict.status, 409, 'status');
      equal(conflict.body['code'], 'IDEMPOTENCY_KEY_CONFLICT', 'código');
      equal(await balanceOf(wallet), '90.00', 'saldo');
    },
  );

  await scenario(
    'mesmo externalTransactionId com outra key é conflito 409 e não grava nada',
    async () => {
      const wallet = await openWallet('100.00');
      const externalTransactionId = unique('bet');

      await submit(wallet, {
        kind: 'BET',
        amount: '10.00',
        externalTransactionId,
      });

      const outboxBefore = await countRows('outbox_messages');
      const conflict = await submit(wallet, {
        kind: 'BET',
        amount: '10.00',
        externalTransactionId,
        idempotencyKey: unique('another-key'),
      });

      equal(conflict.status, 409, 'status');
      equal(conflict.body['code'], 'EXTERNAL_TRANSACTION_CONFLICT', 'código');
      equal(
        await countRows('outbox_messages'),
        outboxBefore,
        'nenhum evento novo',
      );
      equal(await balanceOf(wallet), '90.00', 'saldo');
    },
  );

  await scenario(
    'a idempotency key é por provedor: outro provedor com a mesma key processa',
    async () => {
      const wallet = await openWallet('100.00');
      const externalTransactionId = unique('bet');
      const key = `shared:${externalTransactionId}`;
      const first = await submit(wallet, {
        kind: 'BET',
        amount: '10.00',
        externalTransactionId,
        idempotencyKey: key,
      });
      const other = await submit(wallet, {
        kind: 'BET',
        amount: '10.00',
        externalTransactionId,
        idempotencyKey: key,
        providerId: 'provider-b',
      });

      equal(first.status, 200, 'provider-a');
      equal(other.status, 200, 'provider-b');
      equal(other.body['idempotentReplay'], false, 'provider-b não é replay');
      equal(await balanceOf(wallet), '80.00', 'dois débitos');
    },
  );

  await scenario(
    'sem o header Idempotency-Key responde 400 IDEMPOTENCY_KEY_REQUIRED',
    async () => {
      const wallet = await openWallet('100.00');
      const answer = await call('POST', '/wagering/transactions', {
        body: operationBody(wallet, { kind: 'BET', amount: '1.00' }),
      });

      equal(answer.status, 400, 'status');
      equal(answer.body['code'], 'IDEMPOTENCY_KEY_REQUIRED', 'código');
      equal(await balanceOf(wallet), '100.00', 'saldo');
    },
  );

  await scenario(
    'BET sem saldo é rejeitada com 422 INSUFFICIENT_FUNDS e o replay devolve a mesma rejeição',
    async () => {
      const wallet = await openWallet('10.00');
      const operation = {
        kind: 'BET',
        amount: '10.01',
        externalTransactionId: unique('bet'),
      };
      const rejected = await submit(wallet, operation);

      equal(rejected.status, 422, 'status');
      equal(rejected.body['status'], 'REJECTED', 'estado');
      equal(rejected.body['failureCode'], 'INSUFFICIENT_FUNDS', 'código');
      equal(rejected.body['balance'], money('10.00'), 'saldo observado');

      const replay = await submit(wallet, operation);

      equal(replay.status, 422, 'status do replay');
      equal(replay.body['idempotentReplay'], true, 'replay');
      equal(
        await ledgerCounts(wallet.id),
        { debits: 0, credits: 1 },
        'sem lançamento',
      );
    },
  );

  await scenario(
    'BET que leva o saldo exatamente a zero é aceita',
    async () => {
      const wallet = await openWallet('10.00');
      const answer = await submit(wallet, { kind: 'BET', amount: '10.00' });

      equal(answer.status, 200, 'status');
      equal(answer.body['balance'], money('0.00'), 'saldo zero');
    },
  );

  await scenario(
    'WIN sem referência e WIN com referência à BET creditam',
    async () => {
      const wallet = await openWallet('100.00');
      const bet = await submit(wallet, { kind: 'BET', amount: '20.00' });
      const win = await submit(wallet, {
        kind: 'WIN',
        amount: '50.00',
        reference: bet.externalTransactionId,
      });

      equal(win.status, 200, 'WIN com referência');

      const free = await submit(wallet, { kind: 'WIN', amount: '5.00' });

      equal(free.status, 200, 'WIN sem referência');
      equal(await balanceOf(wallet), '135.00', 'saldo');

      const stored = await call(
        'GET',
        `/wagering/transactions/${String(win.body['transactionId'])}`,
      );

      equal(
        stored.body['referenceTransactionId'],
        bet.body['transactionId'],
        'referência resolvida',
      );
    },
  );

  await scenario(
    'LOSS registra o resultado sem mexer no saldo nem no ledger',
    async () => {
      const wallet = await openWallet('100.00');
      const bet = await submit(wallet, { kind: 'BET', amount: '20.00' });
      const loss = await submit(wallet, {
        kind: 'LOSS',
        amount: '0.00',
        reference: bet.externalTransactionId,
      });

      equal(loss.status, 200, 'status');
      equal(loss.body['balance'], money('80.00'), 'saldo observado');

      const lossWithAmount = await submit(wallet, {
        kind: 'LOSS',
        amount: '20.00',
      });

      equal(lossWithAmount.status, 200, 'LOSS com valor');
      equal(
        await ledgerCounts(wallet.id),
        { debits: 1, credits: 1 },
        'nenhum lançamento do LOSS',
      );

      const events = await database.unsafe(
        'SELECT event_type FROM outbox_messages WHERE aggregate_id = $1',
        [String(loss.body['transactionId'])],
      );

      equal(
        events,
        [{ event_type: 'WagerTransactionProcessed' }],
        'evento de processada do LOSS',
      );
    },
  );

  await scenario(
    'REFUND de BET credita uma vez; o segundo REFUND e o ROLLBACK da mesma BET são ALREADY_REVERSED',
    async () => {
      const wallet = await openWallet('100.00');
      const bet = await submit(wallet, { kind: 'BET', amount: '25.00' });
      const refund = await submit(wallet, {
        kind: 'REFUND',
        amount: '25.00',
        reference: bet.externalTransactionId,
      });

      equal(refund.status, 200, 'REFUND');
      equal(refund.body['balance'], money('100.00'), 'saldo depois do REFUND');

      const secondRefund = await submit(wallet, {
        kind: 'REFUND',
        amount: '25.00',
        reference: bet.externalTransactionId,
      });

      equal(secondRefund.status, 422, 'segundo REFUND');
      equal(
        secondRefund.body['failureCode'],
        'ALREADY_REVERSED',
        'código do segundo REFUND',
      );

      const rollback = await submit(wallet, {
        kind: 'ROLLBACK',
        amount: '25.00',
        reference: bet.externalTransactionId,
      });

      equal(
        rollback.body['failureCode'],
        'ALREADY_REVERSED',
        'ROLLBACK da BET já estornada',
      );
      equal(await balanceOf(wallet), '100.00', 'saldo');
      equal(
        await ledgerCounts(wallet.id),
        { debits: 1, credits: 2 },
        'um crédito de estorno só',
      );
    },
  );

  await scenario(
    'ROLLBACK faz o inverso: de BET credita, de WIN debita, de REFUND debita',
    async () => {
      const wallet = await openWallet('100.00');
      const bet = await submit(wallet, { kind: 'BET', amount: '10.00' });

      equal(
        (
          await submit(wallet, {
            kind: 'ROLLBACK',
            amount: '10.00',
            reference: bet.externalTransactionId,
          })
        ).body['balance'],
        money('100.00'),
        'ROLLBACK de BET',
      );

      const win = await submit(wallet, { kind: 'WIN', amount: '30.00' });

      equal(
        (
          await submit(wallet, {
            kind: 'ROLLBACK',
            amount: '30.00',
            reference: win.externalTransactionId,
          })
        ).body['balance'],
        money('100.00'),
        'ROLLBACK de WIN',
      );

      const secondBet = await submit(wallet, { kind: 'BET', amount: '20.00' });
      const refund = await submit(wallet, {
        kind: 'REFUND',
        amount: '20.00',
        reference: secondBet.externalTransactionId,
      });

      equal(
        (
          await submit(wallet, {
            kind: 'ROLLBACK',
            amount: '20.00',
            reference: refund.externalTransactionId,
          })
        ).body['balance'],
        money('80.00'),
        'ROLLBACK de REFUND',
      );
    },
  );

  await scenario(
    'ROLLBACK que deixaria o saldo negativo é REVERSAL_WOULD_OVERDRAW, diferente de aposta sem saldo',
    async () => {
      const wallet = await openWallet('0.00');
      const win = await submit(wallet, { kind: 'WIN', amount: '50.00' });

      await submit(wallet, { kind: 'BET', amount: '50.00' });

      const rollback = await submit(wallet, {
        kind: 'ROLLBACK',
        amount: '50.00',
        reference: win.externalTransactionId,
      });

      equal(rollback.status, 422, 'status');
      equal(rollback.body['failureCode'], 'REVERSAL_WOULD_OVERDRAW', 'código');
      equal(await balanceOf(wallet), '0.00', 'saldo nunca negativo');
    },
  );

  await scenario(
    'regras de referência: valor, tipo, rodada, jogador, referência rejeitada e a própria transação',
    async () => {
      const wallet = await openWallet('100.00');
      const otherWallet = await openWallet('100.00');
      const bet = await submit(wallet, { kind: 'BET', amount: '10.00' });
      const win = await submit(wallet, { kind: 'WIN', amount: '10.00' });
      const rejectedBet = await submit(wallet, {
        kind: 'BET',
        amount: '999.00',
      });
      const otherBet = await submit(otherWallet, {
        kind: 'BET',
        amount: '10.00',
      });
      const cases: [string, Operation, TestWallet, string][] = [
        [
          'valor diferente',
          {
            kind: 'REFUND',
            amount: '9.00',
            reference: bet.externalTransactionId,
          },
          wallet,
          'AMOUNT_MISMATCH',
        ],
        [
          'REFUND de WIN',
          {
            kind: 'REFUND',
            amount: '10.00',
            reference: win.externalTransactionId,
          },
          wallet,
          'INVALID_REFERENCE_KIND',
        ],
        [
          'outra rodada',
          {
            kind: 'REFUND',
            amount: '10.00',
            reference: bet.externalTransactionId,
            roundId: 'round-2',
          },
          wallet,
          'REFERENCE_MISMATCH',
        ],
        [
          'BET de outra wallet',
          {
            kind: 'REFUND',
            amount: '10.00',
            reference: otherBet.externalTransactionId,
          },
          wallet,
          'REFERENCE_MISMATCH',
        ],
        [
          'BET rejeitada',
          {
            kind: 'REFUND',
            amount: '999.00',
            reference: rejectedBet.externalTransactionId,
          },
          wallet,
          'REFERENCE_NOT_PROCESSED',
        ],
        [
          'a própria transação',
          {
            kind: 'REFUND',
            amount: '10.00',
            externalTransactionId: 'self-reference-1',
            reference: 'self-reference-1',
          },
          wallet,
          'REFERENCE_MISMATCH',
        ],
      ];

      for (const [description, operation, target, code] of cases) {
        const answer = await submit(target, operation);

        equal(answer.status, 422, `${description}: status`);
        equal(answer.body['failureCode'], code, `${description}: código`);
      }

      equal(
        await balanceOf(wallet),
        '100.00',
        'saldo não mudou com as rejeições',
      );
    },
  );

  await scenario(
    'REFUND antes da BET fica PENDING_REFERENCE (202) e grava o evento',
    async () => {
      const wallet = await openWallet('100.00');
      const lateBet = unique('late-bet');
      const refund = await submit(wallet, {
        kind: 'REFUND',
        amount: '10.00',
        reference: lateBet,
      });

      equal(refund.status, 202, 'status');
      equal(refund.body['status'], 'PENDING_REFERENCE', 'estado');
      equal(refund.body['balance'], null, 'sem saldo');

      const events = await database.unsafe(
        'SELECT event_type FROM outbox_messages WHERE aggregate_id = $1',
        [String(refund.body['transactionId'])],
      );

      equal(
        events,
        [{ event_type: 'WagerTransactionPendingReference' }],
        'evento',
      );

      const replay = await submit(wallet, {
        kind: 'REFUND',
        amount: '10.00',
        reference: lateBet,
        externalTransactionId: refund.externalTransactionId,
      });

      equal(replay.status, 202, 'replay ainda pendente');

      const bet = await submit(wallet, {
        kind: 'BET',
        amount: '10.00',
        externalTransactionId: lateBet,
      });

      equal(bet.status, 200, 'a BET chega depois');
      equal(
        await balanceOf(wallet),
        '90.00',
        'sem worker rodando, o REFUND continua esperando',
      );
    },
  );

  await scenario(
    'moeda diferente da wallet é CURRENCY_MISMATCH e dono diferente é WALLET_OWNER_MISMATCH',
    async () => {
      const wallet = await openWallet('100.00');
      const currency = await submit(wallet, {
        kind: 'BET',
        amount: '10.00',
        currency: 'USD',
      });

      equal(currency.status, 422, 'moeda: status');
      equal(currency.body['failureCode'], 'CURRENCY_MISMATCH', 'moeda: código');
      equal(
        currency.body['balance'],
        null,
        'moeda: não revela o saldo da wallet',
      );

      const owner = await submit(wallet, {
        kind: 'BET',
        amount: '10.00',
        playerId: unique('intruder'),
      });

      equal(owner.status, 422, 'dono: status');
      equal(owner.body['failureCode'], 'WALLET_OWNER_MISMATCH', 'dono: código');
      equal(owner.body['balance'], null, 'dono: não revela o saldo da wallet');
      equal(await balanceOf(wallet), '100.00', 'saldo');
    },
  );

  await scenario(
    'wallet inexistente responde 404 e não grava nada',
    async () => {
      const wallet = await openWallet('1.00');
      const before = [
        await countRows('wager_transactions'),
        await countRows('outbox_messages'),
      ];
      const answer = await submit(wallet, {
        kind: 'BET',
        amount: '1.00',
        walletId: crypto.randomUUID(),
      });

      equal(answer.status, 404, 'status');
      equal(answer.body['code'], 'WALLET_NOT_FOUND', 'código');
      equal(
        [
          await countRows('wager_transactions'),
          await countRows('outbox_messages'),
        ],
        before,
        'nada gravado',
      );
    },
  );

  const invalidOperations: [
    string,
    Partial<Operation> & { rawMoney?: unknown },
    string,
  ][] = [
    ['OPENING enviado de fora', { kind: 'OPENING' }, 'INVALID_REQUEST'],
    ['tipo desconhecido', { kind: 'JACKPOT' }, 'INVALID_REQUEST'],
    [
      'BET com referência',
      { kind: 'BET', reference: 'transaction-1' },
      'REFERENCE_NOT_ALLOWED',
    ],
    ['REFUND sem referência', { kind: 'REFUND' }, 'REFERENCE_REQUIRED'],
    ['ROLLBACK sem referência', { kind: 'ROLLBACK' }, 'REFERENCE_REQUIRED'],
    [
      'BET de valor zero',
      { kind: 'BET', amount: '0.00' },
      'INVALID_TRANSACTION_AMOUNT',
    ],
    [
      'provedor internal',
      { kind: 'BET', providerId: 'internal' },
      'RESERVED_PROVIDER',
    ],
    [
      'valor com três casas',
      { kind: 'BET', amount: '1.001' },
      'INVALID_AMOUNT',
    ],
    ['valor negativo', { kind: 'BET', amount: '-5.00' }, 'INVALID_AMOUNT'],
    ['notação científica', { kind: 'BET', amount: '5e1' }, 'INVALID_AMOUNT'],
    ['moeda inválida', { kind: 'BET', currency: 'REAL' }, 'INVALID_CURRENCY'],
    [
      'valor como número',
      { kind: 'BET', rawMoney: { amount: 10, currency: 'BRL' } },
      'INVALID_REQUEST',
    ],
    [
      'walletId que não é UUID',
      { kind: 'BET', walletId: 'wallet-1' },
      'INVALID_REQUEST',
    ],
  ];

  for (const [description, change, code] of invalidOperations) {
    await scenario(
      `submeter recusa ${description} com 400 ${code} e não grava nada`,
      async () => {
        const wallet = await openWallet('100.00');
        const transactionsBefore = await countRows('wager_transactions');
        const body = operationBody(wallet, {
          kind: 'BET',
          amount: '10.00',
          ...change,
        });

        if (change.rawMoney !== undefined) {
          body['money'] = change.rawMoney;
        }

        const answer = await call('POST', '/wagering/transactions', {
          body,
          headers: { 'idempotency-key': unique('key') },
        });

        equal(answer.status, 400, 'status');
        equal(answer.body['code'], code, 'código');
        equal(
          await countRows('wager_transactions'),
          transactionsBefore,
          'nada gravado',
        );
        equal(await balanceOf(wallet), '100.00', 'saldo');
      },
    );
  }

  await scenario(
    'submeter recusa campo faltando e campo a mais com 400 INVALID_REQUEST',
    async () => {
      const wallet = await openWallet('100.00');
      const missing = operationBody(wallet, { kind: 'BET', amount: '1.00' });

      delete missing['roundId'];

      const extra = {
        ...operationBody(wallet, { kind: 'BET', amount: '1.00' }),
        bonus: '1.00',
      };

      for (const [name, body] of [
        ['faltando', missing],
        ['a mais', extra],
      ] as const) {
        const answer = await call('POST', '/wagering/transactions', {
          body,
          headers: { 'idempotency-key': unique('key') },
        });

        equal(answer.status, 400, `campo ${name}`);
        equal(
          answer.body['code'],
          'INVALID_REQUEST',
          `código do campo ${name}`,
        );
      }
    },
  );
}

async function reconcile(walletId: string, port?: number): Promise<ApiAnswer> {
  return call('POST', `/wallets/${walletId}/reconciliation`, {}, port);
}

async function divergencesCountedBy(port: number): Promise<number> {
  const response = await fetch(`http://localhost:${String(port)}/metrics`);
  const line = (await response.text())
    .split('\n')
    .find((metric) =>
      metric.startsWith('wallet_reconciliation_divergences_total '),
    );

  return Number(line?.split(' ')[1]);
}

async function storeBalanceBehindTheLedger(
  walletId: string,
  balance: string,
): Promise<void> {
  await database.begin(async (transaction) => {
    await transaction.unsafe('SET LOCAL session_replication_role = replica');
    await transaction.unsafe(
      'UPDATE wallets SET balance = $1::numeric WHERE id = $2::uuid',
      [balance, walletId],
    );
  });
}

async function reconciliationScenarios(): Promise<void> {
  await scenario(
    'reconciliação: cada instância responde o formato do desafio, com o saldo reconstruído pelo ledger',
    async () => {
      const wallet = await openWallet('975.00');

      await submit(wallet, { kind: 'BET', amount: '25.00' });
      await submit(wallet, { kind: 'BET', amount: '50.00' });

      for (const port of instancePorts) {
        const answer = await reconcile(wallet.id, port);

        equal(answer.status, 200, `status na porta ${String(port)}`);
        equal(
          answer.body,
          {
            walletId: wallet.id,
            storedBalance: money('900.00'),
            calculatedBalance: money('900.00'),
            difference: money('0.00'),
            consistent: true,
            checkedEntries: 3,
          },
          `resposta na porta ${String(port)}`,
        );
      }
    },
  );

  await scenario(
    'reconciliação: rodando sem parar durante 100 apostas concorrentes em três APIs, nunca acusa divergência falsa',
    async () => {
      const wallet = await openWallet('1000.00');
      let betsFinished = false;
      const bets = Promise.all(
        Array.from({ length: 100 }, (_value, index) =>
          submit(
            wallet,
            { kind: 'BET', amount: '1.00' },
            instancePorts[index % instancePorts.length],
          ),
        ),
      ).finally(() => {
        betsFinished = true;
      });
      const answers: ApiAnswer[] = [];

      while (!betsFinished) {
        answers.push(await reconcile(wallet.id));
      }

      await bets;

      const entryCounts = new Set(
        answers.map((answer) => answer.body['checkedEntries']),
      );
      const falseDivergences = answers.filter(
        (answer) => answer.body['consistent'] !== true,
      );

      check(
        entryCounts.size > 2,
        `reconciliou no meio das apostas: ${String(entryCounts.size)} estados vistos em ${String(answers.length)} reconciliações`,
      );
      console.log(
        `         ${String(answers.length)} reconciliações durante as apostas, ${String(entryCounts.size)} estados diferentes do ledger`,
      );
      equal(falseDivergences.length, 0, 'nenhuma divergência falsa');

      const final = await reconcile(wallet.id);

      equal(final.body['storedBalance'], money('900.00'), 'saldo final');
      equal(final.body['checkedEntries'], 101, 'abertura e 100 débitos');
      equal(final.body['consistent'], true, 'consistente no fim');
    },
  );

  await scenario(
    'reconciliação: divergência forçada no banco aparece na resposta e na métrica da instância que respondeu, e nada é corrigido',
    async () => {
      const wallet = await openWallet('100.00');
      const [port = instancePorts[0]] = instancePorts.slice(1);
      const before = await divergencesCountedBy(port);

      await storeBalanceBehindTheLedger(wallet.id, '70.00');

      try {
        const answer = await reconcile(wallet.id, port);

        equal(answer.status, 200, 'status');
        equal(answer.body['consistent'], false, 'sinalizada na resposta');
        equal(answer.body['difference'], money('-30.00'), 'diferença');
        equal(
          answer.body['calculatedBalance'],
          money('100.00'),
          'o ledger continua dizendo 100',
        );
        equal(
          (await divergencesCountedBy(port)) - before,
          1,
          'contabilizada na métrica',
        );
        equal(await balanceOf(wallet), '70.00', 'nada foi corrigido');
      } finally {
        await storeBalanceBehindTheLedger(wallet.id, '100.00');
      }

      equal(
        (await reconcile(wallet.id, port)).body['consistent'],
        true,
        'consistente de novo depois de desfazer a corrupção',
      );
    },
  );

  await scenario(
    'reconciliação: wallet inexistente responde 404 e id inválido responde 400',
    async () => {
      const missing = await reconcile(crypto.randomUUID());
      const invalid = await reconcile('not-a-uuid');

      equal(missing.status, 404, 'inexistente');
      equal(missing.body['code'], 'WALLET_NOT_FOUND', 'código');
      equal(invalid.status, 400, 'inválido');
      equal(invalid.body['code'], 'INVALID_REQUEST', 'código');
    },
  );
}

async function queryScenarios(): Promise<void> {
  await scenario(
    'consultar transação pelo id interno e pelo id do provedor',
    async () => {
      const wallet = await openWallet('100.00');
      const bet = await submit(wallet, { kind: 'BET', amount: '15.00' });
      const byId = await call(
        'GET',
        `/wagering/transactions/${String(bet.body['transactionId'])}`,
      );

      equal(byId.status, 200, 'por id');
      equal(byId.body['status'], 'PROCESSED', 'estado');
      equal(byId.body['money'], money('15.00'), 'valor');
      equal(byId.body['balance'], money('85.00'), 'saldo observado');

      const byProvider = await call(
        'GET',
        `/providers/provider-a/wagering/transactions/${bet.externalTransactionId}`,
      );

      equal(byProvider.status, 200, 'por provedor');
      equal(
        byProvider.body['id'],
        bet.body['transactionId'],
        'mesma transação',
      );
      equal(
        (
          await call(
            'GET',
            `/providers/provider-b/wagering/transactions/${bet.externalTransactionId}`,
          )
        ).status,
        404,
        'outro provedor não acha',
      );
      equal(
        (await call('GET', `/wagering/transactions/${crypto.randomUUID()}`))
          .status,
        404,
        'id inexistente',
      );
      equal(
        (await call('GET', '/wagering/transactions/abc')).status,
        400,
        'id inválido',
      );
    },
  );

  await scenario(
    'ledger paginado: cursor opaco e estável, páginas reconstroem o saldo',
    async () => {
      const wallet = await openWallet('100.00');

      for (let index = 0; index < 6; index += 1) {
        await submit(wallet, {
          kind: index % 2 === 0 ? 'BET' : 'WIN',
          amount: '5.00',
        });
      }

      const seen: Json[] = [];
      let cursor: string | null = null;
      let pages = 0;

      do {
        const query: string =
          cursor === null ? '?limit=2' : `?limit=2&cursor=${cursor}`;
        const page = await call('GET', `/wallets/${wallet.id}/ledger${query}`);

        equal(page.status, 200, `página ${String(pages + 1)}`);

        const items = page.body['items'] as Json[];

        if (cursor !== null) {
          const again = await call(
            'GET',
            `/wallets/${wallet.id}/ledger${query}`,
          );

          equal(again.body, page.body, 'a mesma página volta igual');
        }

        seen.push(...items);
        cursor = page.body['nextCursor'] as string | null;
        pages += 1;
      } while (cursor !== null && pages < 10);
      equal(pages, 4, 'quantidade de páginas');
      equal(
        seen.map((entry) => entry['walletVersion']),
        [1, 2, 3, 4, 5, 6, 7],
        'versões em ordem, sem pular',
      );

      let balance = 0n;

      for (const entry of seen) {
        const cents = BigInt(
          String((entry['money'] as Json)['amount']).replace('.', ''),
        );

        balance += entry['direction'] === 'CREDIT' ? cents : -cents;
      }

      equal(balance.toString(), '10000', 'soma do ledger em centavos');
      equal(await balanceOf(wallet), '100.00', 'saldo da wallet');
    },
  );

  await scenario(
    'ledger recusa cursor inventado, limit fora do intervalo e wallet inexistente',
    async () => {
      const wallet = await openWallet('1.00');
      const badCursor = await call(
        'GET',
        `/wallets/${wallet.id}/ledger?cursor=inventado`,
      );

      equal(badCursor.status, 400, 'cursor');
      equal(badCursor.body['code'], 'INVALID_CURSOR', 'código do cursor');

      for (const limit of ['0', '101', 'dez', '1.5']) {
        equal(
          (await call('GET', `/wallets/${wallet.id}/ledger?limit=${limit}`))
            .status,
          400,
          `limit ${limit}`,
        );
      }

      equal(
        (await call('GET', `/wallets/${crypto.randomUUID()}/ledger`)).status,
        404,
        'wallet inexistente',
      );
    },
  );
}

async function concurrencyScenarios(): Promise<void> {
  for (let round = 1; round <= 10; round += 1) {
    await scenario(
      `cenário obrigatório ${String(round)}/10: 100.00 e duas apostas de 80.00 ao mesmo tempo em instâncias diferentes`,
      async () => {
        const wallet = await openWallet('100.00');
        const answers = await Promise.all([
          submit(wallet, { kind: 'BET', amount: '80.00' }, instancePorts[0]),
          submit(wallet, { kind: 'BET', amount: '80.00' }, instancePorts[1]),
        ]);

        equal(
          answers
            .map((answer) => String(answer.body['status']))
            .sort((left, right) => left.localeCompare(right)),
          ['PROCESSED', 'REJECTED'],
          'estados',
        );

        const rejected = answers.find(
          (answer) => answer.body['status'] === 'REJECTED',
        );

        equal(rejected?.status, 422, 'status da rejeitada');
        equal(
          rejected?.body['failureCode'],
          'INSUFFICIENT_FUNDS',
          'código da rejeitada',
        );
        equal(await balanceOf(wallet), '20.00', 'saldo final');
        equal(
          (await ledgerCounts(wallet.id)).debits,
          1,
          'exatamente um débito',
        );

        for (const answer of answers) {
          await submit(
            wallet,
            {
              kind: 'BET',
              amount: '80.00',
              externalTransactionId: answer.externalTransactionId,
            },
            instancePorts[2],
          );
        }

        equal(
          (await ledgerCounts(wallet.id)).debits,
          1,
          'o retry das duas não duplica o débito',
        );
        equal(await balanceOf(wallet), '20.00', 'saldo depois dos retries');
      },
    );
  }

  await scenario(
    'a mesma aposta enviada 50 vezes ao mesmo tempo nas três instâncias: um débito só',
    async () => {
      const wallet = await openWallet('100.00');
      const operation = {
        kind: 'BET',
        amount: '25.00',
        externalTransactionId: unique('bet'),
      };
      const answers = await Promise.all(
        Array.from({ length: 50 }, () => submit(wallet, operation)),
      );

      equal(
        new Set(answers.map((answer) => answer.body['transactionId'])).size,
        1,
        'um único transactionId',
      );
      equal(
        answers.filter((answer) => answer.body['idempotentReplay'] === false)
          .length,
        1,
        'uma resposta original',
      );
      check(
        answers.every((answer) => answer.status === 200),
        'todas respondem 200',
      );
      equal(await balanceOf(wallet), '75.00', 'saldo');
      equal((await ledgerCounts(wallet.id)).debits, 1, 'um débito');
    },
  );

  await scenario(
    '30 apostas de 10.00 sobre 100.00 ao mesmo tempo: exatamente 10 entram e o saldo nunca fica negativo',
    async () => {
      const wallet = await openWallet('100.00');
      const answers = await Promise.all(
        Array.from({ length: 30 }, () =>
          submit(wallet, { kind: 'BET', amount: '10.00' }),
        ),
      );

      equal(
        answers.filter((answer) => answer.status === 200).length,
        10,
        'processadas',
      );
      equal(
        answers.filter(
          (answer) => answer.body['failureCode'] === 'INSUFFICIENT_FUNDS',
        ).length,
        20,
        'rejeitadas',
      );
      equal(await balanceOf(wallet), '0.00', 'saldo');
    },
  );

  await scenario(
    '20 wallets com 5 apostas cada, tudo ao mesmo tempo: nenhuma wallet mistura saldo',
    async () => {
      const wallets = await Promise.all(
        Array.from({ length: 20 }, () => openWallet('50.00')),
      );

      await Promise.all(
        wallets.flatMap((wallet) =>
          Array.from({ length: 5 }, () =>
            submit(wallet, { kind: 'BET', amount: '3.00' }),
          ),
        ),
      );

      for (const wallet of wallets) {
        equal(await balanceOf(wallet), '35.00', `saldo da wallet ${wallet.id}`);
      }
    },
  );

  await scenario(
    'apostas, prêmios e estornos misturados na mesma wallet ao mesmo tempo',
    async () => {
      const wallet = await openWallet('500.00');
      const bets = await Promise.all(
        Array.from({ length: 10 }, () =>
          submit(wallet, { kind: 'BET', amount: '10.00' }),
        ),
      );

      await Promise.all([
        ...bets.slice(0, 5).map((bet) =>
          submit(wallet, {
            kind: 'REFUND',
            amount: '10.00',
            reference: bet.externalTransactionId,
          }),
        ),
        ...bets.slice(5).map((bet) =>
          submit(wallet, {
            kind: 'WIN',
            amount: '20.00',
            reference: bet.externalTransactionId,
          }),
        ),
        ...Array.from({ length: 5 }, () =>
          submit(wallet, { kind: 'BET', amount: '7.00' }),
        ),
      ]);
      equal(await balanceOf(wallet), '515.00', 'saldo');
    },
  );

  await scenario(
    'dois REFUNDs da mesma BET ao mesmo tempo: um processa, o outro é ALREADY_REVERSED',
    async () => {
      const wallet = await openWallet('100.00');
      const bet = await submit(wallet, { kind: 'BET', amount: '40.00' });
      const answers = await Promise.all(
        instancePorts.map((port) =>
          submit(
            wallet,
            {
              kind: 'REFUND',
              amount: '40.00',
              reference: bet.externalTransactionId,
            },
            port,
          ),
        ),
      );

      equal(
        answers.filter((answer) => answer.status === 200).length,
        1,
        'processados',
      );
      equal(
        answers.filter(
          (answer) => answer.body['failureCode'] === 'ALREADY_REVERSED',
        ).length,
        2,
        'rejeitados',
      );
      equal(await balanceOf(wallet), '100.00', 'crédito uma vez só');
    },
  );
}

async function persistenceScenarios(): Promise<void> {
  const wallet = await openWallet('100.00');
  const operation = {
    kind: 'BET',
    amount: '33.00',
    externalTransactionId: unique('bet'),
  };
  const original = await submit(wallet, operation);

  await scenario(
    'idempotência no banco: depois de reiniciar as três instâncias, o replay devolve a mesma resposta',
    async () => {
      await stopInstances();
      await startInstances();

      for (const port of instancePorts) {
        const replay = await submit(wallet, operation, port);

        equal(replay.status, 200, `replay na porta ${String(port)}`);
        equal(
          replay.body,
          { ...original.body, idempotentReplay: true },
          'mesma resposta',
        );
      }

      equal(await balanceOf(wallet), '67.00', 'saldo depois do reinício');
      equal((await ledgerCounts(wallet.id)).debits, 1, 'nenhum débito novo');
    },
  );
}

async function infrastructureFailureScenarios(): Promise<void> {
  await scenario(
    'banco fora do ar: 503 TEMPORARILY_UNAVAILABLE com Retry-After, e o ready avisa',
    async () => {
      const broken = startInstance(brokenInstancePort, {
        POSTGRES_PORT: unreachableDatabasePort,
      });

      try {
        await waitUntilReady(brokenInstancePort, 503);

        const ready = await call(
          'GET',
          '/health/ready',
          {},
          brokenInstancePort,
        );

        equal(ready.status, 503, 'ready');

        const wallet = { id: crypto.randomUUID(), playerId: 'player' };
        const answer = await submit(
          wallet,
          { kind: 'BET', amount: '1.00' },
          brokenInstancePort,
        );

        equal(answer.status, 503, 'submissão');
        equal(answer.body['code'], 'TEMPORARILY_UNAVAILABLE', 'código');
        equal(answer.headers.get('retry-after'), '1', 'Retry-After');

        const query = await call(
          'GET',
          `/wallets/${wallet.id}`,
          {},
          brokenInstancePort,
        );

        equal(query.status, 503, 'consulta');

        for (const path of [
          `/wallets/${wallet.id}/ledger`,
          `/wagering/transactions/${crypto.randomUUID()}`,
          '/providers/provider-a/wagering/transactions/transaction-1',
        ]) {
          const answer503 = await call('GET', path, {}, brokenInstancePort);

          equal(answer503.status, 503, `GET ${path}`);
          equal(
            answer503.headers.get('retry-after'),
            '1',
            `Retry-After de ${path}`,
          );
        }

        const reconciliationWithoutDatabase = await call(
          'POST',
          `/wallets/${wallet.id}/reconciliation`,
          {},
          brokenInstancePort,
        );

        equal(
          reconciliationWithoutDatabase.status,
          503,
          'reconciliação sem banco',
        );
        equal(
          reconciliationWithoutDatabase.body['code'],
          'TEMPORARILY_UNAVAILABLE',
          'código da reconciliação sem banco',
        );

        const readyBody = ready.body['dependencies'] as Json[];

        equal(
          readyBody.find(
            (dependency) => dependency['dependency'] === 'postgres',
          )?.['status'],
          'down',
          'o ready diz que o postgres caiu',
        );

        const invalidOnBroken = await call(
          'GET',
          '/wallets/abc',
          {},
          brokenInstancePort,
        );

        equal(
          invalidOnBroken.status,
          400,
          'pedido inválido continua 400 mesmo sem banco',
        );

        const opening = await call(
          'POST',
          '/wallets',
          { body: { playerId: 'p', initialBalance: money('1.00') } },
          brokenInstancePort,
        );

        equal(opening.status, 503, 'abertura');
      } finally {
        broken.kill('SIGTERM');
        await broken.exited;
      }
    },
  );
}

async function databaseInvariantScenarios(): Promise<void> {
  await scenario(
    'invariante final: a reconciliação pela API confirma cada wallet do banco, nas três instâncias',
    async () => {
      const rows = (await database.unsafe(
        'SELECT id::text FROM wallets ORDER BY created_at',
      )) as { id: string }[];
      const divergent: string[] = [];

      for (
        let start = 0;
        start < rows.length;
        start += reconciliationBatchSize
      ) {
        const batch = rows.slice(start, start + reconciliationBatchSize);
        const answers = await Promise.all(
          batch.map((row, index) =>
            reconcile(row.id, instancePorts[index % instancePorts.length]),
          ),
        );

        divergent.push(
          ...answers
            .filter((answer) => answer.body['consistent'] !== true)
            .map((answer) => String(answer.body['walletId'])),
        );
      }

      console.log(
        `         ${String(rows.length)} wallets reconciliadas pela API`,
      );
      equal(divergent, [], 'wallets divergentes');
    },
  );

  await scenario(
    'invariante final: em toda wallet o saldo é igual ao saldo reconstruído pelo ledger',
    async () => {
      const broken = await database.unsafe(`
      SELECT wallet.id FROM wallets wallet
      LEFT JOIN wallet_ledger_entries entry ON entry.wallet_id = wallet.id
      GROUP BY wallet.id, wallet.balance
      HAVING wallet.balance <> COALESCE(SUM(CASE entry.direction WHEN 'CREDIT' THEN entry.amount ELSE -entry.amount END), 0)
    `);
      equal(broken.length, 0, 'wallets com saldo diferente do ledger');

      const [summary] = (await database.unsafe(
        'SELECT count(*)::int AS wallets FROM wallets',
      )) as { wallets: number }[];

      check((summary?.wallets ?? 0) > 50, 'muitas wallets conferidas');
    },
  );

  await scenario(
    'nenhum saldo negativo e as versões do ledger seguem sem buraco',
    async () => {
      equal(
        (await database.unsafe('SELECT 1 FROM wallets WHERE balance < 0'))
          .length,
        0,
        'saldos negativos',
      );

      const gaps = await database.unsafe(`
      SELECT wallet.id FROM wallets wallet
      JOIN wallet_ledger_entries entry ON entry.wallet_id = wallet.id
      GROUP BY wallet.id, wallet.version
      HAVING max(entry.wallet_version) <> wallet.version OR count(*) <> max(entry.wallet_version) - min(entry.wallet_version) + 1
    `);
      equal(gaps.length, 0, 'wallets com versões fora de ordem');
    },
  );

  await scenario(
    'cada transação processada que mexe no saldo tem um lançamento, e as outras nenhum',
    async () => {
      const wrong = await database.unsafe(`
      SELECT transaction.id FROM wager_transactions transaction
      LEFT JOIN wallet_ledger_entries entry ON entry.transaction_id = transaction.id
      GROUP BY transaction.id, transaction.status, transaction.kind
      HAVING count(entry.id) <> CASE WHEN transaction.status = 'PROCESSED' AND transaction.kind <> 'LOSS' THEN 1 ELSE 0 END
    `);
      equal(wrong.length, 0, 'transações com lançamento errado');
    },
  );

  await scenario('nenhuma referência foi revertida duas vezes', async () => {
    const twice = await database.unsafe(`
      SELECT reference_transaction_id FROM wager_transactions
      WHERE kind IN ('REFUND', 'ROLLBACK') AND status = 'PROCESSED'
      GROUP BY reference_transaction_id HAVING count(*) > 1
    `);

    equal(twice.length, 0, 'referências revertidas mais de uma vez');
  });

  await scenario(
    'outbox: cada resultado gravou o seu evento, e não há evento sem transação confirmada',
    async () => {
      const counts = (await database.unsafe(`
      SELECT
        (SELECT count(*) FROM wager_transactions WHERE status = 'PROCESSED')::int AS processed,
        (SELECT count(*) FROM outbox_messages WHERE event_type = 'WagerTransactionProcessed')::int AS processed_events,
        (SELECT count(*) FROM wager_transactions WHERE status = 'REJECTED')::int AS rejected,
        (SELECT count(*) FROM outbox_messages WHERE event_type = 'WagerTransactionRejected')::int AS rejected_events,
        (SELECT count(*) FROM wager_transactions transaction
          WHERE transaction.status = 'PENDING_REFERENCE'
            AND NOT EXISTS (
              SELECT 1 FROM outbox_messages message
              WHERE message.aggregate_id = transaction.id
                AND message.event_type = 'WagerTransactionPendingReference'
            ))::int AS pending_without_event,
        (SELECT count(*) FROM (
          SELECT message.aggregate_id FROM outbox_messages message
          LEFT JOIN wager_transactions transaction ON transaction.id = message.aggregate_id
          WHERE message.event_type = 'WagerTransactionPendingReference'
          GROUP BY message.aggregate_id, transaction.reference_external_transaction_id
          HAVING count(*) > 1 OR transaction.reference_external_transaction_id IS NULL
        ) wrong)::int AS wrong_pending_events,
        (SELECT count(*) FROM wallet_ledger_entries)::int AS entries,
        (SELECT count(*) FROM outbox_messages WHERE event_type = 'WalletBalanceChanged')::int AS balance_events
    `)) as Record<string, number>[];
      const row = counts[0] ?? {};

      equal(row['processed_events'], row['processed'], 'eventos de processada');
      equal(row['rejected_events'], row['rejected'], 'eventos de rejeitada');
      equal(row['pending_without_event'], 0, 'pendente sem evento');
      equal(
        row['wrong_pending_events'],
        0,
        'evento de pendente repetido ou de transação sem referência',
      );
      equal(
        row['balance_events'],
        row['entries'],
        'um WalletBalanceChanged por lançamento',
      );

      const orphans = await database.unsafe(`
      SELECT id FROM outbox_messages message
      WHERE NOT EXISTS (SELECT 1 FROM wager_transactions WHERE id = message.aggregate_id)
        AND NOT EXISTS (SELECT 1 FROM wallets WHERE id = message.aggregate_id)
    `);
      equal(orphans.length, 0, 'eventos sem transação ou wallet');
      equal(
        (
          await database.unsafe(
            'SELECT 1 FROM outbox_messages WHERE published_at < occurred_at',
          )
        ).length,
        0,
        'nenhum evento publicado antes de acontecer',
      );
    },
  );

  await scenario(
    'dinheiro nunca é número de ponto flutuante: todas as colunas de valor são numeric(20,2)',
    async () => {
      const columns = (await database.unsafe(`
      SELECT table_name, column_name, data_type, numeric_precision, numeric_scale
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND column_name IN ('balance', 'amount', 'balance_before', 'balance_after', 'observed_balance')
      ORDER BY table_name, column_name
    `)) as {
        data_type: string;
        numeric_precision: number;
        numeric_scale: number;
      }[];

      equal(columns.length, 6, 'colunas de dinheiro');
      check(
        columns.every(
          (column) =>
            column.data_type === 'numeric' &&
            column.numeric_precision === 20 &&
            column.numeric_scale === 2,
        ),
        'todas numeric(20,2)',
      );
    },
  );

  await scenario(
    'ledger auditável: o banco recusa alterar ou apagar lançamentos',
    async () => {
      const [entry] = (await database.unsafe(
        'SELECT id FROM wallet_ledger_entries LIMIT 1',
      )) as { id: string }[];

      for (const statement of [
        'UPDATE wallet_ledger_entries SET amount = amount + 1 WHERE id = $1',
        'DELETE FROM wallet_ledger_entries WHERE id = $1',
      ]) {
        let refused = false;

        try {
          await database.unsafe(statement, [entry?.id]);
        } catch {
          refused = true;
        }

        check(refused, `o banco recusou: ${statement}`);
      }

      let truncateRefused = false;

      try {
        await database.unsafe('TRUNCATE wallet_ledger_entries CASCADE');
      } catch {
        truncateRefused = true;
      }

      check(truncateRefused, 'o banco recusou o TRUNCATE');
    },
  );
}

async function edgeCaseScenarios(): Promise<void> {
  await scenario(
    'crédito acima do maior saldo possível: 422 AMOUNT_OUT_OF_RANGE e nada é gravado',
    async () => {
      const wallet = await openWallet(largestBalance);
      const before = [
        await countRows('wager_transactions'),
        await countRows('outbox_messages'),
      ];
      const answer = await submit(wallet, { kind: 'WIN', amount: '0.01' });

      equal(answer.status, 422, 'status');
      equal(answer.body['code'], 'AMOUNT_OUT_OF_RANGE', 'código');
      equal(
        [
          await countRows('wager_transactions'),
          await countRows('outbox_messages'),
        ],
        before,
        'nada gravado',
      );
      equal(await balanceOf(wallet), largestBalance, 'saldo');

      const bet = await submit(wallet, {
        kind: 'BET',
        amount: largestBalance,
      });

      equal(
        bet.body['balance'],
        money('0.00'),
        'o maior valor possível também sai inteiro',
      );
    },
  );

  await scenario(
    'WIN, LOSS e ROLLBACK que chegam antes da referência ficam PENDING_REFERENCE',
    async () => {
      const wallet = await openWallet('100.00');

      for (const kind of ['WIN', 'LOSS', 'ROLLBACK']) {
        const answer = await submit(wallet, {
          kind,
          amount: '10.00',
          reference: unique('missing'),
        });

        equal(answer.status, 202, `${kind}: status`);
        equal(answer.body['status'], 'PENDING_REFERENCE', `${kind}: estado`);
      }

      equal(await balanceOf(wallet), '100.00', 'saldo');
      equal(
        await ledgerCounts(wallet.id),
        { debits: 0, credits: 1 },
        'sem lançamento',
      );
    },
  );

  await scenario(
    'ROLLBACK de um REFUND que ainda espera a BET também espera',
    async () => {
      const wallet = await openWallet('100.00');
      const refund = await submit(wallet, {
        kind: 'REFUND',
        amount: '10.00',
        reference: unique('missing-bet'),
      });
      const rollback = await submit(wallet, {
        kind: 'ROLLBACK',
        amount: '10.00',
        reference: refund.externalTransactionId,
      });

      equal(rollback.status, 202, 'status');
      equal(rollback.body['status'], 'PENDING_REFERENCE', 'estado');
    },
  );

  await scenario(
    'a referência é procurada só no mesmo provedor: a BET de outro provedor não serve',
    async () => {
      const wallet = await openWallet('100.00');
      const bet = await submit(wallet, { kind: 'BET', amount: '10.00' });
      const refund = await submit(wallet, {
        kind: 'REFUND',
        amount: '10.00',
        reference: bet.externalTransactionId,
        providerId: 'provider-b',
      });

      equal(refund.status, 202, 'fica esperando');
      equal(await balanceOf(wallet), '90.00', 'nada foi estornado');
    },
  );

  await scenario(
    'replay de cada tipo de resultado devolve o mesmo status e o mesmo corpo',
    async () => {
      const wallet = await openWallet('50.00');
      const bet = await submit(wallet, { kind: 'BET', amount: '10.00' });
      const operations: Operation[] = [
        {
          kind: 'BET',
          amount: '999.00',
          externalTransactionId: unique('rejected'),
        },
        {
          kind: 'REFUND',
          amount: '9.00',
          reference: bet.externalTransactionId,
          externalTransactionId: unique('mismatch'),
        },
        {
          kind: 'REFUND',
          amount: '1.00',
          reference: unique('missing'),
          externalTransactionId: unique('pending'),
        },
        { kind: 'LOSS', amount: '0.00', externalTransactionId: unique('loss') },
        {
          kind: 'BET',
          amount: '1.00',
          currency: 'USD',
          externalTransactionId: unique('currency'),
        },
      ];

      for (const operation of operations) {
        const first = await submit(wallet, operation);
        const replay = await submit(wallet, operation);

        equal(
          replay.status,
          first.status,
          `${operation.kind}: status do replay`,
        );
        equal(
          replay.body,
          { ...first.body, idempotentReplay: true },
          `${operation.kind}: corpo do replay`,
        );
      }

      equal(
        await balanceOf(wallet),
        '40.00',
        'só a primeira BET mexeu no saldo',
      );
    },
  );

  await scenario(
    'a mesma chave com payloads diferentes ao mesmo tempo: um processa, iguais são replay, diferentes são conflito',
    async () => {
      const wallet = await openWallet('100.00');
      const externalTransactionId = unique('bet');
      const key = `provider-a:${externalTransactionId}`;
      const answers = await Promise.all(
        Array.from({ length: 20 }, (_value, index) =>
          submit(wallet, {
            kind: 'BET',
            amount: index % 2 === 0 ? '10.00' : '11.00',
            externalTransactionId,
            idempotencyKey: key,
          }),
        ),
      );
      const original = answers.filter(
        (answer) => answer.body['idempotentReplay'] === false,
      );

      equal(original.length, 1, 'uma processa');

      const winnerAmount = original[0]?.body['balance'] as Json | undefined;
      const replays = answers.filter(
        (answer) => answer.body['idempotentReplay'] === true,
      );
      const conflicts = answers.filter((answer) => answer.status === 409);

      equal(
        replays.length + conflicts.length,
        19,
        'as outras são replay ou conflito',
      );
      equal(replays.length, 9, 'replays do mesmo payload');
      equal(conflicts.length, 10, 'conflitos do outro payload');
      check(winnerAmount !== undefined, 'a vencedora tem saldo');
      equal((await ledgerCounts(wallet.id)).debits, 1, 'um débito');
    },
  );

  await scenario(
    'valores são normalizados para duas casas, e zeros à esquerda são aceitos',
    async () => {
      const wallet = await openWallet('100');

      equal(await balanceOf(wallet), '100.00', 'saldo inicial normalizado');
      equal(
        (await submit(wallet, { kind: 'BET', amount: '25' })).body['balance'],
        money('75.00'),
        'valor sem casas',
      );
      equal(
        (await submit(wallet, { kind: 'BET', amount: '0.5' })).body['balance'],
        money('74.50'),
        'uma casa',
      );
      equal(
        (await submit(wallet, { kind: 'BET', amount: '004.50' })).body[
          'balance'
        ],
        money('70.00'),
        'zeros à esquerda',
      );
    },
  );

  await scenario(
    'valores com espaço, vírgula, sinal de mais ou separador de milhar são recusados',
    async () => {
      const wallet = await openWallet('100.00');

      for (const amount of [
        ' 25.00',
        '25.00 ',
        '25,00',
        '+25.00',
        '1,000.00',
        '1_000',
        '0x19',
        '.50',
        '25.',
      ]) {
        const answer = await submit(wallet, { kind: 'BET', amount });

        equal(answer.status, 400, `valor "${amount}"`);
        equal(
          answer.body['code'],
          'INVALID_AMOUNT',
          `código do valor "${amount}"`,
        );
      }

      equal(await balanceOf(wallet), '100.00', 'saldo');
    },
  );

  await scenario(
    'wallet multimoeda: USD aceita aposta em USD e recusa aposta em BRL',
    async () => {
      const wallet = await openWallet('10.00', 'USD');
      const usd = await submit(wallet, {
        kind: 'BET',
        amount: '4.00',
        currency: 'USD',
      });

      equal(usd.status, 200, 'aposta em USD');
      equal(usd.body['balance'], money('6.00', 'USD'), 'saldo em USD');

      const brl = await submit(wallet, { kind: 'BET', amount: '4.00' });

      equal(brl.body['failureCode'], 'CURRENCY_MISMATCH', 'aposta em BRL');
    },
  );

  await scenario(
    'wallet com saldo zero rejeita a aposta com INSUFFICIENT_FUNDS',
    async () => {
      const wallet = await openWallet('0.00');
      const answer = await submit(wallet, { kind: 'BET', amount: '0.01' });

      equal(answer.body['failureCode'], 'INSUFFICIENT_FUNDS', 'código');
    },
  );

  await scenario(
    'limites de tamanho: 255 caracteres passam e 256 são recusados',
    async () => {
      const wallet = await openWallet('100.00');
      const limit = 'a'.repeat(255);
      const tooLong = 'a'.repeat(256);

      equal(
        (
          await submit(wallet, {
            kind: 'BET',
            amount: '1.00',
            externalTransactionId: limit,
            idempotencyKey: unique('key'),
          })
        ).status,
        200,
        'externalTransactionId de 255',
      );
      equal(
        (
          await submit(wallet, {
            kind: 'BET',
            amount: '1.00',
            externalTransactionId: tooLong,
            idempotencyKey: unique('key'),
          })
        ).status,
        400,
        'externalTransactionId de 256',
      );
      equal(
        (
          await submit(wallet, {
            kind: 'BET',
            amount: '1.00',
            idempotencyKey: 'k'.repeat(255),
          })
        ).status,
        200,
        'key de 255',
      );

      const longKey = await submit(wallet, {
        kind: 'BET',
        amount: '1.00',
        idempotencyKey: 'k'.repeat(256),
      });

      equal(longKey.status, 400, 'key de 256');
      equal(
        longKey.body['code'],
        'IDEMPOTENCY_KEY_REQUIRED',
        'código da key longa',
      );
      equal(
        (
          await submit(wallet, {
            kind: 'BET',
            amount: '1.00',
            providerId: tooLong,
          })
        ).status,
        400,
        'providerId de 256',
      );

      const blankKey = await submit(wallet, {
        kind: 'BET',
        amount: '1.00',
        idempotencyKey: '   ',
      });

      equal(blankKey.body['code'], 'IDEMPOTENCY_KEY_REQUIRED', 'key em branco');

      const longPlayer = await call('POST', '/wallets', {
        body: { playerId: tooLong, initialBalance: money('1.00') },
      });

      equal(longPlayer.status, 400, 'playerId de 256 na abertura');
      equal(
        (
          await call(
            'GET',
            `/providers/provider-a/wagering/transactions/${tooLong}`,
          )
        ).status,
        400,
        'consulta com id de 256',
      );
    },
  );

  await scenario(
    'corpo que não é JSON, lista ou null no lugar do objeto: 400 INVALID_REQUEST',
    async () => {
      const wallet = await openWallet('100.00');
      const key = { 'idempotency-key': unique('key') };
      const cases: [string, RequestOptions][] = [
        [
          'texto puro',
          {
            rawBody: 'BET 10.00',
            headers: { ...key, 'content-type': 'text/plain' },
          },
        ],
        ['sem corpo', { headers: key }],
        ['lista', { rawBody: '[]', headers: key }],
        ['null', { rawBody: 'null', headers: key }],
        ['número', { rawBody: '42', headers: key }],
      ];

      for (const [description, options] of cases) {
        const answer = await call('POST', '/wagering/transactions', options);

        equal(answer.status, 400, `${description}: status`);
        equal(answer.body['code'], 'INVALID_REQUEST', `${description}: código`);
      }

      equal(await balanceOf(wallet), '100.00', 'saldo');
    },
  );

  await scenario(
    'método que a rota não aceita responde 404 ROUTE_NOT_FOUND',
    async () => {
      const wallet = await openWallet('1.00');

      for (const [method, path] of [
        ['DELETE', `/wallets/${wallet.id}`],
        ['PUT', `/wallets/${wallet.id}`],
        ['PATCH', '/wagering/transactions'],
        ['GET', '/wagering/transactions'],
        ['DELETE', `/wallets/${wallet.id}/ledger`],
      ] as const) {
        const answer = await call(method, path);

        equal(answer.status, 404, `${method} ${path}`);
        equal(answer.body['code'], 'ROUTE_NOT_FOUND', `código de ${method}`);
      }

      equal(await balanceOf(wallet), '1.00', 'a wallet continua lá');
    },
  );

  await scenario(
    'correlation id vazio ou longo demais é trocado por um gerado',
    async () => {
      const empty = await call('GET', '/health/live', {
        headers: { 'x-correlation-id': '' },
      });

      check(
        (empty.headers.get('x-correlation-id') ?? '').length > 0,
        'vazio vira um gerado',
      );

      const long = 'c'.repeat(129);
      const tooLong = await call('GET', '/health/live', {
        headers: { 'x-correlation-id': long },
      });

      check(
        tooLong.headers.get('x-correlation-id') !== long,
        'longo demais é trocado',
      );

      const exact = 'c'.repeat(128);

      equal(
        (
          await call('GET', '/health/live', {
            headers: { 'x-correlation-id': exact },
          })
        ).headers.get('x-correlation-id'),
        exact,
        '128 caracteres passam',
      );

      const onError = await call('GET', '/wallets/abc', {
        headers: { 'x-correlation-id': 'erro-1' },
      });

      equal(
        onError.headers.get('x-correlation-id'),
        'erro-1',
        'também volta numa resposta de erro',
      );
    },
  );

  await scenario(
    'o correlation id do pedido chega aos eventos da transação',
    async () => {
      const wallet = await openWallet('100.00');
      const body = operationBody(wallet, { kind: 'BET', amount: '5.00' });
      const answer = await call('POST', '/wagering/transactions', {
        body,
        headers: {
          'idempotency-key': unique('key'),
          'x-correlation-id': 'aposta-42',
        },
      });
      const events = (await database.unsafe(
        `SELECT payload ->> 'correlationId' AS correlation FROM outbox_messages
       WHERE aggregate_id = $1::uuid OR (aggregate_id = $2::uuid AND payload -> 'data' ->> 'transactionId' = $1::text)`,
        [String(answer.body['transactionId']), wallet.id],
      )) as { correlation: string }[];

      equal(
        events.map((event) => event.correlation),
        ['aposta-42', 'aposta-42'],
        'eventos com o correlation id',
      );
    },
  );

  await scenario(
    'ledger: wallet sem movimento, página padrão de 50 e página máxima de 100',
    async () => {
      const empty = await openWallet('0.00');
      const emptyPage = await call('GET', `/wallets/${empty.id}/ledger`);

      equal(
        emptyPage.body,
        { items: [], nextCursor: null },
        'wallet sem movimento',
      );

      const wallet = await openWallet('1000.00');

      await Promise.all(
        Array.from({ length: 119 }, () =>
          submit(wallet, { kind: 'BET', amount: '1.00' }),
        ),
      );

      const firstPage = await call('GET', `/wallets/${wallet.id}/ledger`);

      equal((firstPage.body['items'] as Json[]).length, 50, 'página padrão');

      const maximum = await call(
        'GET',
        `/wallets/${wallet.id}/ledger?limit=100`,
      );

      equal((maximum.body['items'] as Json[]).length, 100, 'página máxima');

      const rest = await call(
        'GET',
        `/wallets/${wallet.id}/ledger?limit=100&cursor=${String(maximum.body['nextCursor'])}`,
      );

      equal((rest.body['items'] as Json[]).length, 20, 'o que sobrou');
      equal(rest.body['nextCursor'], null, 'última página');

      const lastEntry = (rest.body['items'] as Json[]).at(-1);

      equal(
        lastEntry?.['balanceAfter'],
        money('881.00'),
        'o último lançamento bate com o saldo',
      );
      equal(await balanceOf(wallet), '881.00', 'saldo');
    },
  );

  await scenario(
    'cada lançamento do ledger aponta para uma transação que a API devolve',
    async () => {
      const wallet = await openWallet('100.00');
      const bet = await submit(wallet, { kind: 'BET', amount: '7.00' });
      const page = await call('GET', `/wallets/${wallet.id}/ledger`);
      const items = page.body['items'] as Json[];

      equal(
        items.map((entry) => entry['direction']),
        ['CREDIT', 'DEBIT'],
        'direções',
      );
      equal(
        items[1]?.['transactionId'],
        bet.body['transactionId'],
        'o débito é da aposta',
      );

      const opening = await call(
        'GET',
        `/wagering/transactions/${String(items[0]?.['transactionId'])}`,
      );

      equal(opening.body['kind'], 'OPENING', 'o crédito é da abertura');
      equal(opening.body['providerId'], 'internal', 'provedor interno');

      const byProvider = await call(
        'GET',
        `/providers/internal/wagering/transactions/opening:${wallet.id}`,
      );

      equal(
        byProvider.body['id'],
        opening.body['id'],
        'a abertura também aparece pelo id externo',
      );
    },
  );

  await scenario(
    'consultar uma transação rejeitada mostra o código e o saldo observado',
    async () => {
      const wallet = await openWallet('5.00');
      const rejected = await submit(wallet, { kind: 'BET', amount: '6.00' });
      const stored = await call(
        'GET',
        `/wagering/transactions/${String(rejected.body['transactionId'])}`,
      );

      equal(stored.body['status'], 'REJECTED', 'estado');
      equal(stored.body['failureCode'], 'INSUFFICIENT_FUNDS', 'código');
      equal(stored.body['balance'], money('5.00'), 'saldo observado');
      equal(stored.body['processedAt'], null, 'sem data de processamento');
    },
  );
}

async function idempotencyDetailScenarios(): Promise<void> {
  await scenario(
    'replay reconhece o mesmo payload escrito de outro jeito: valor sem casas e campos em outra ordem',
    async () => {
      const wallet = await openWallet('100.00');
      const externalTransactionId = unique('bet');
      const headers = {
        'idempotency-key': `provider-a:${externalTransactionId}`,
      };
      const body = operationBody(wallet, {
        kind: 'BET',
        amount: '25.00',
        externalTransactionId,
      });
      const first = await call('POST', '/wagering/transactions', {
        body,
        headers,
      });
      const reordered = Object.fromEntries(
        Object.entries({
          ...body,
          money: { currency: 'BRL', amount: '25' },
        }).reverse(),
      );
      const replay = await call('POST', '/wagering/transactions', {
        body: reordered,
        headers,
      });

      equal(replay.status, 200, 'status');
      equal(
        replay.body,
        { ...first.body, idempotentReplay: true },
        'mesma resposta',
      );

      const otherCorrelation = await call('POST', '/wagering/transactions', {
        body,
        headers: { ...headers, 'x-correlation-id': 'outro-pedido' },
      });

      equal(
        otherCorrelation.body['idempotentReplay'],
        true,
        'outro correlation id continua replay',
      );
      equal(await balanceOf(wallet), '75.00', 'um débito');
    },
  );

  await scenario(
    'mesma chave mudando só a wallet, a rodada, o jogo, o tipo ou a referência é conflito',
    async () => {
      const wallet = await openWallet('100.00');
      const otherWallet = await openWallet('100.00');
      const externalTransactionId = unique('bet');
      const headers = {
        'idempotency-key': `provider-a:${externalTransactionId}`,
      };
      const body = operationBody(wallet, {
        kind: 'WIN',
        amount: '5.00',
        externalTransactionId,
      });

      await call('POST', '/wagering/transactions', { body, headers });

      const changes: [string, Json][] = [
        [
          'wallet',
          { walletId: otherWallet.id, playerId: otherWallet.playerId },
        ],
        ['rodada', { roundId: 'round-2' }],
        ['jogo', { gameId: 'another-game' }],
        ['tipo', { kind: 'LOSS' }],
        ['referência', { referenceExternalTransactionId: 'bet-1' }],
        ['moeda', { money: money('5.00', 'USD') }],
      ];

      for (const [description, change] of changes) {
        const answer = await call('POST', '/wagering/transactions', {
          body: { ...body, ...change },
          headers,
        });

        equal(answer.status, 409, `${description}: status`);
        equal(
          answer.body['code'],
          'IDEMPOTENCY_KEY_CONFLICT',
          `${description}: código`,
        );
      }

      equal(await balanceOf(wallet), '105.00', 'só o primeiro creditou');
      equal(await balanceOf(otherWallet), '100.00', 'a outra wallet não mudou');
    },
  );

  await scenario(
    'replay de uma rejeição enviado 20 vezes ao mesmo tempo continua uma rejeição só',
    async () => {
      const wallet = await openWallet('5.00');
      const operation = {
        kind: 'BET',
        amount: '6.00',
        externalTransactionId: unique('bet'),
      };
      const answers = await Promise.all(
        Array.from({ length: 20 }, () => submit(wallet, operation)),
      );

      check(
        answers.every((answer) => answer.status === 422),
        'todas 422',
      );
      equal(
        new Set(answers.map((answer) => answer.body['transactionId'])).size,
        1,
        'uma transação',
      );

      const rows = await database.unsafe(
        'SELECT 1 FROM wager_transactions WHERE external_transaction_id = $1',
        [operation.externalTransactionId],
      );

      equal(rows.length, 1, 'gravada uma vez');
    },
  );
}

async function referenceKindScenarios(): Promise<void> {
  await scenario(
    'combinações de referência proibidas são INVALID_REFERENCE_KIND',
    async () => {
      const wallet = await openWallet('500.00');
      const bet = await submit(wallet, { kind: 'BET', amount: '10.00' });
      const win = await submit(wallet, {
        kind: 'WIN',
        amount: '10.00',
        reference: bet.externalTransactionId,
      });
      const loss = await submit(wallet, {
        kind: 'LOSS',
        amount: '10.00',
        reference: bet.externalTransactionId,
      });
      const otherBet = await submit(wallet, { kind: 'BET', amount: '10.00' });
      const refund = await submit(wallet, {
        kind: 'REFUND',
        amount: '10.00',
        reference: otherBet.externalTransactionId,
      });
      const thirdBet = await submit(wallet, { kind: 'BET', amount: '10.00' });
      const rollback = await submit(wallet, {
        kind: 'ROLLBACK',
        amount: '10.00',
        reference: thirdBet.externalTransactionId,
      });
      const cases: [string, Operation][] = [
        [
          'WIN de WIN',
          {
            kind: 'WIN',
            amount: '10.00',
            reference: win.externalTransactionId,
          },
        ],
        [
          'WIN de REFUND',
          {
            kind: 'WIN',
            amount: '10.00',
            reference: refund.externalTransactionId,
          },
        ],
        [
          'LOSS de LOSS',
          {
            kind: 'LOSS',
            amount: '10.00',
            reference: loss.externalTransactionId,
          },
        ],
        [
          'REFUND de REFUND',
          {
            kind: 'REFUND',
            amount: '10.00',
            reference: refund.externalTransactionId,
          },
        ],
        [
          'REFUND de LOSS',
          {
            kind: 'REFUND',
            amount: '10.00',
            reference: loss.externalTransactionId,
          },
        ],
        [
          'ROLLBACK de ROLLBACK',
          {
            kind: 'ROLLBACK',
            amount: '10.00',
            reference: rollback.externalTransactionId,
          },
        ],
        [
          'ROLLBACK de LOSS',
          {
            kind: 'ROLLBACK',
            amount: '10.00',
            reference: loss.externalTransactionId,
          },
        ],
      ];
      const balanceBefore = await balanceOf(wallet);

      for (const [description, operation] of cases) {
        const answer = await submit(wallet, operation);

        equal(answer.status, 422, `${description}: status`);
        equal(
          answer.body['failureCode'],
          'INVALID_REFERENCE_KIND',
          `${description}: código`,
        );
      }

      equal(await balanceOf(wallet), balanceBefore, 'nada mudou');
    },
  );

  await scenario(
    'ROLLBACK de WIN com valor diferente é AMOUNT_MISMATCH, e WIN de outra rodada é REFERENCE_MISMATCH',
    async () => {
      const wallet = await openWallet('100.00');
      const bet = await submit(wallet, { kind: 'BET', amount: '10.00' });
      const win = await submit(wallet, { kind: 'WIN', amount: '30.00' });
      const rollback = await submit(wallet, {
        kind: 'ROLLBACK',
        amount: '29.99',
        reference: win.externalTransactionId,
      });

      equal(
        rollback.body['failureCode'],
        'AMOUNT_MISMATCH',
        'ROLLBACK com valor diferente',
      );

      const otherRound = await submit(wallet, {
        kind: 'WIN',
        amount: '30.00',
        reference: bet.externalTransactionId,
        roundId: 'round-9',
      });

      equal(
        otherRound.body['failureCode'],
        'REFERENCE_MISMATCH',
        'WIN de outra rodada',
      );

      const lossOtherRound = await submit(wallet, {
        kind: 'LOSS',
        amount: '0.00',
        reference: bet.externalTransactionId,
        roundId: 'round-9',
      });

      equal(
        lossOtherRound.body['failureCode'],
        'REFERENCE_MISMATCH',
        'LOSS de outra rodada',
      );
    },
  );

  await scenario(
    'a abertura da wallet não pode ser referenciada por um provedor',
    async () => {
      const wallet = await openWallet('100.00');
      const rollback = await submit(wallet, {
        kind: 'ROLLBACK',
        amount: '100.00',
        reference: `opening:${wallet.id}`,
      });

      equal(
        rollback.status,
        202,
        'o provedor não enxerga a abertura e fica esperando',
      );
      equal(await balanceOf(wallet), '100.00', 'a abertura não foi revertida');
    },
  );

  await scenario(
    'REFUND e ROLLBACK da mesma BET ao mesmo tempo: só um reverte',
    async () => {
      const wallet = await openWallet('100.00');
      const bet = await submit(wallet, { kind: 'BET', amount: '50.00' });
      const answers = await Promise.all([
        submit(
          wallet,
          {
            kind: 'REFUND',
            amount: '50.00',
            reference: bet.externalTransactionId,
          },
          instancePorts[0],
        ),
        submit(
          wallet,
          {
            kind: 'ROLLBACK',
            amount: '50.00',
            reference: bet.externalTransactionId,
          },
          instancePorts[1],
        ),
      ]);

      equal(
        answers.filter((answer) => answer.status === 200).length,
        1,
        'uma reversão',
      );
      equal(
        answers.filter(
          (answer) => answer.body['failureCode'] === 'ALREADY_REVERSED',
        ).length,
        1,
        'a outra é ALREADY_REVERSED',
      );
      equal(await balanceOf(wallet), '100.00', 'crédito uma vez só');
    },
  );
}

async function ledgerDetailScenarios(): Promise<void> {
  await scenario(
    'wallet aberta com zero: o primeiro lançamento é o do prêmio, na versão 2',
    async () => {
      const wallet = await openWallet('0.00');
      const win = await submit(wallet, { kind: 'WIN', amount: '10.00' });

      equal(win.status, 200, 'WIN');

      const found = await call('GET', `/wallets/${wallet.id}`);

      equal(found.body['version'], 2, 'versão da wallet');

      const page = await call('GET', `/wallets/${wallet.id}/ledger`);
      const items = page.body['items'] as Json[];

      equal(
        items.map((entry) => entry['walletVersion']),
        [2],
        'versão do lançamento',
      );
      equal(items[0]?.['balanceBefore'], money('0.00'), 'começa do zero');
      equal(
        (await submit(wallet, { kind: 'BET', amount: '10.00' })).body[
          'balance'
        ],
        money('0.00'),
        'aposta tudo',
      );
    },
  );

  await scenario('a versão sobe só quando o saldo muda', async () => {
    const wallet = await openWallet('100.00');

    await submit(wallet, { kind: 'LOSS', amount: '0.00' });
    await submit(wallet, { kind: 'BET', amount: '999.00' });
    await submit(wallet, {
      kind: 'REFUND',
      amount: '1.00',
      reference: unique('missing'),
    });
    equal(
      (await call('GET', `/wallets/${wallet.id}`)).body['version'],
      1,
      'LOSS, rejeição e pendente não mudam a versão',
    );
    await submit(wallet, { kind: 'BET', amount: '1.00' });
    await submit(wallet, { kind: 'WIN', amount: '1.00' });
    equal(
      (await call('GET', `/wallets/${wallet.id}`)).body['version'],
      3,
      'cada movimento sobe uma versão',
    );
  });

  await scenario(
    'o cursor continua válido quando entram movimentos novos, e as páginas antigas não mudam',
    async () => {
      const wallet = await openWallet('100.00');

      await submit(wallet, { kind: 'BET', amount: '1.00' });

      const first = await call('GET', `/wallets/${wallet.id}/ledger?limit=2`);

      equal(first.body['nextCursor'], null, 'por enquanto é a última página');

      const end = await call('GET', `/wallets/${wallet.id}/ledger?limit=1`);
      const cursor = String(end.body['nextCursor']);

      await submit(wallet, { kind: 'BET', amount: '1.00' });
      await submit(wallet, { kind: 'BET', amount: '1.00' });

      const firstAgain = await call(
        'GET',
        `/wallets/${wallet.id}/ledger?limit=1`,
      );

      equal(
        firstAgain.body['items'],
        end.body['items'],
        'a primeira página não mudou',
      );

      const next = await call(
        'GET',
        `/wallets/${wallet.id}/ledger?limit=10&cursor=${cursor}`,
      );

      equal(
        (next.body['items'] as Json[]).map((entry) => entry['walletVersion']),
        [2, 3, 4],
        'continua de onde parou',
      );
    },
  );

  await scenario(
    'ledger lido enquanto apostas entram ao mesmo tempo nunca mostra buraco nem saldo errado',
    async () => {
      const wallet = await openWallet('1000.00');
      const writes = Promise.all(
        Array.from({ length: 60 }, () =>
          submit(wallet, { kind: 'BET', amount: '1.00' }),
        ),
      );
      const reads: Json[][] = [];

      for (let attempt = 0; attempt < 10; attempt += 1) {
        const page = await call(
          'GET',
          `/wallets/${wallet.id}/ledger?limit=100`,
        );

        reads.push(page.body['items'] as Json[]);
      }

      await writes;

      for (const items of reads) {
        const versions = items.map((entry) => Number(entry['walletVersion']));

        equal(
          versions,
          versions.map((_version, index) => index + 1),
          'versões sem buraco',
        );

        for (let index = 1; index < items.length; index += 1) {
          equal(
            items[index]?.['balanceBefore'],
            items[index - 1]?.['balanceAfter'],
            'cada lançamento continua o anterior',
          );
        }
      }
    },
  );
}

async function httpDetailScenarios(): Promise<void> {
  await scenario(
    'payload grande demais responde 413 PAYLOAD_TOO_LARGE',
    async () => {
      const wallet = await openWallet('1.00');
      const body = {
        ...operationBody(wallet, { kind: 'BET', amount: '1.00' }),
        gameId: 'g'.repeat(200_000),
      };
      const answer = await call('POST', '/wagering/transactions', {
        body,
        headers: { 'idempotency-key': unique('key') },
      });

      equal(answer.status, 413, 'status');
      equal(answer.body['code'], 'PAYLOAD_TOO_LARGE', 'código');
    },
  );

  await scenario(
    'o Swagger fica em /docs e a especificação em /docs-json em cada instância',
    async () => {
      for (const port of instancePorts) {
        const page = await fetch(`http://localhost:${String(port)}/docs`);

        equal(page.status, 200, `página na porta ${String(port)}`);
        check(
          (await page.text()).includes('swagger-ui'),
          'é a página do Swagger',
        );

        const specification = await call('GET', '/docs-json', {}, port);

        check(
          Object.keys(specification.body['paths'] as Json).includes(
            '/wagering/transactions',
          ),
          'tem a rota de transações',
        );
      }
    },
  );

  await scenario('respostas de sucesso e de erro são JSON', async () => {
    for (const path of ['/health/live', '/wallets/abc', '/nao-existe']) {
      const response = await fetch(
        `http://localhost:${String(instancePort())}${path}`,
      );

      check(
        (response.headers.get('content-type') ?? '').startsWith(
          'application/json',
        ),
        `content-type de ${path}`,
      );
      await response.text();
    }
  });

  await scenario(
    'identificadores com acentos e símbolos são aceitos e devolvidos iguais',
    async () => {
      const playerId = `jogador-ção-${crypto.randomUUID()}`;
      const opened = await call('POST', '/wallets', {
        body: { playerId, initialBalance: money('10.00') },
      });

      equal(opened.body['playerId'], playerId, 'jogador');

      const wallet = { id: String(opened.body['id']), playerId };
      const externalTransactionId = `aposta/ü#${crypto.randomUUID()}`;
      const bet = await submit(wallet, {
        kind: 'BET',
        amount: '1.00',
        externalTransactionId,
      });

      equal(bet.status, 200, 'aposta');

      const found = await call(
        'GET',
        `/providers/provider-a/wagering/transactions/${encodeURIComponent(externalTransactionId)}`,
      );

      equal(
        found.body['externalTransactionId'],
        externalTransactionId,
        'consulta pelo id externo',
      );
    },
  );
}

async function crashScenarios(): Promise<void> {
  await scenario(
    'instância morta com kill -9 no meio de 300 apostas: nada fica pela metade e o reenvio não duplica',
    async () => {
      const total = 300;
      const wallet = await openWallet('1000.00');
      const operations = Array.from({ length: total }, () => ({
        kind: 'BET',
        amount: '1.00',
        externalTransactionId: unique('bet'),
      }));
      const victimPort = instancePorts[0] ?? 3101;
      const countCommitted = async () => {
        const [stored] = (await database.unsafe(
          'SELECT count(*)::int AS total FROM wager_transactions WHERE wallet_id = $1 AND kind = $2',
          [wallet.id, 'BET'],
        )) as { total: number }[];

        return stored?.total ?? 0;
      };
      const inFlight = Promise.allSettled(
        operations.map((operation) => submit(wallet, operation, victimPort)),
      );

      for (let attempt = 0; attempt < 2_000; attempt += 1) {
        if ((await countCommitted()) >= 20) {
          break;
        }

        await Bun.sleep(2);
      }

      instances[0]?.kill('SIGKILL');

      const inFlightResults = await inFlight;

      await instances[0]?.exited;
      check(
        inFlightResults.some((result) => result.status === 'rejected'),
        'a instância morreu com pedidos ainda em andamento',
      );

      const committed = await countCommitted();

      check(
        committed > 0 && committed < total,
        `a queda aconteceu no meio: ${String(committed)} de ${String(total)} confirmadas`,
      );
      console.log(
        `         ${String(committed)} de ${String(total)} apostas estavam confirmadas quando a instância morreu`,
      );
      equal(
        (await ledgerCounts(wallet.id)).debits,
        committed,
        'cada aposta gravada tem o seu débito, e nenhuma ficou pela metade',
      );
      instances[0] = startInstance(victimPort);
      await waitUntilReady(victimPort);

      const retries = await Promise.all(
        operations.map((operation) => submit(wallet, operation)),
      );

      check(
        retries.every((answer) => answer.status === 200),
        'todas processadas no reenvio',
      );
      equal(
        retries.filter((answer) => answer.body['idempotentReplay'] === true)
          .length,
        committed,
        'as confirmadas antes da queda voltam como replay',
      );
      equal(
        (await ledgerCounts(wallet.id)).debits,
        total,
        'exatamente um débito por aposta',
      );
      equal(await balanceOf(wallet), '700.00', 'saldo final');
    },
  );

  await scenario(
    'Postgres fora do ar e de volta: as instâncias respondem 503 e se recuperam sem reiniciar',
    async () => {
      const wallet = await openWallet('100.00');

      try {
        await stopPostgres();

        for (const port of instancePorts) {
          const answer = await submit(
            wallet,
            { kind: 'BET', amount: '1.00' },
            port,
          );

          equal(
            answer.status,
            503,
            `aposta na porta ${String(port)} com o banco parado`,
          );
          equal(answer.body['code'], 'TEMPORARILY_UNAVAILABLE', 'código');
          equal(
            (await call('GET', '/health/ready', {}, port)).status,
            503,
            `ready na porta ${String(port)}`,
          );
          equal(
            (await call('GET', '/health/live', {}, port)).status,
            200,
            `live continua de pé na porta ${String(port)}`,
          );
        }
      } finally {
        await startPostgres();
      }

      await Promise.all(instancePorts.map((port) => waitUntilReady(port)));

      for (const port of instancePorts) {
        const answer = await submit(
          wallet,
          { kind: 'BET', amount: '1.00' },
          port,
        );

        equal(
          answer.status,
          200,
          `aposta na porta ${String(port)} depois da volta`,
        );
      }

      equal(
        await balanceOf(wallet),
        '97.00',
        'só as apostas depois da volta entraram',
      );
      equal((await ledgerCounts(wallet.id)).debits, 3, 'três débitos');
    },
  );
}

function startWorker(environment: Record<string, string> = {}): Subprocess {
  const queues = scenarioQueues;
  const eventsQueue = scenarioEventsQueue;

  if (queues === undefined || eventsQueue === undefined) {
    throw new Error('the scenario queues were not created');
  }

  const port = nextWorkerPort;
  const logFile = nextLogFile('worker');

  nextWorkerPort += 1;

  const worker = Bun.spawn(['bun', 'src/worker.ts'], {
    env: {
      ...process.env,
      ...testEnvironment,
      WORKER_PORT: String(port),
      LOG_LEVEL: 'info',
      WAGER_TRANSACTIONS_QUEUE: queues.queueName,
      WAGER_TRANSACTIONS_DEAD_LETTER_QUEUE: queues.deadLetterQueueName,
      SQS_WAIT_TIME_SECONDS: '1',
      SQS_RETRY_BASE_DELAY_SECONDS: '1',
      SQS_MAXIMUM_RECEIVE_COUNT: '5',
      PENDING_REFERENCE_MAXIMUM_ATTEMPTS: String(
        scenarioPendingReferenceMaximumAttempts,
      ),
      PENDING_REFERENCE_INITIAL_DELAY_MILLISECONDS: '300',
      PENDING_REFERENCE_MAXIMUM_DELAY_MILLISECONDS: '600',
      PENDING_REFERENCE_LEASE_SECONDS: '2',
      PENDING_REFERENCE_POLL_INTERVAL_MILLISECONDS: '100',
      WAGERING_EVENTS_QUEUE: eventsQueue.queueName,
      OUTBOX_LEASE_SECONDS: String(scenarioOutboxLeaseSeconds),
      OUTBOX_POLL_INTERVAL_MILLISECONDS: String(
        scenarioOutboxPollIntervalMilliseconds,
      ),
      ...environment,
    },
    stdout: Bun.file(logFile),
    stderr: 'ignore',
  });

  workerPorts.set(worker, port);
  workerLogFiles.set(worker, logFile);

  return worker;
}

async function startWorkers(): Promise<void> {
  workers = Array.from({ length: workerCount }, () => startWorker());
  await Bun.sleep(1_500);
}

async function stopWorkers(): Promise<void> {
  for (const worker of workers) {
    worker.kill('SIGTERM');
  }

  await Promise.all(workers.map((worker) => worker.exited));
  workers = [];
}

async function waitFor(
  condition: () => Promise<boolean>,
  timeoutMilliseconds = 20_000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMilliseconds;

  while (Date.now() < deadline) {
    if (await condition()) {
      return true;
    }

    await Bun.sleep(100);
  }

  return false;
}

function queueOperation(
  wallet: TestWallet,
  operation: Operation,
): { messageId: string; body: string; externalTransactionId: string } {
  const body = operationBody(wallet, operation);
  const externalTransactionId = String(body['externalTransactionId']);
  const message = wagerTransactionRequested({
    ...(body as unknown as Parameters<typeof wagerTransactionRequested>[0]),
    idempotencyKey:
      operation.idempotencyKey ??
      `${String(body['providerId'])}:${externalTransactionId}`,
  });

  return { ...message, externalTransactionId };
}

async function sendToQueue(
  body: string,
  groupId: string = crypto.randomUUID(),
): Promise<void> {
  await scenarioQueues?.send(body, groupId);
}

async function transactionByExternalId(
  externalTransactionId: string,
  providerId = 'provider-a',
): Promise<ApiAnswer> {
  return call(
    'GET',
    `/providers/${providerId}/wagering/transactions/${encodeURIComponent(externalTransactionId)}`,
  );
}

async function deadLetterReasons(): Promise<string[]> {
  const reasons: string[] = [];

  for (let round = 0; round < 3; round += 1) {
    const messages = (await scenarioQueues?.deadLetters()) ?? [];

    if (messages.length === 0) {
      break;
    }

    reasons.push(
      ...messages.map((message) =>
        String(message.MessageAttributes?.['failureReason']?.StringValue),
      ),
    );
  }

  return reasons;
}

async function inboxCount(messageId: string): Promise<number> {
  const rows = await database.unsafe(
    'SELECT 1 FROM inbox_messages WHERE message_id = $1',
    [messageId],
  );

  return rows.length;
}

async function queueScenarios(): Promise<void> {
  await scenario(
    'fila: uma BET pela fila é processada, grava a inbox e usa o messageId como causa dos eventos',
    async () => {
      const wallet = await openWallet('100.00');
      const message = queueOperation(wallet, { kind: 'BET', amount: '25.00' });

      await sendToQueue(message.body, wallet.id);
      check(
        await waitFor(async () => (await balanceOf(wallet)) === '75.00'),
        'a aposta foi aplicada',
      );
      equal(
        (await transactionByExternalId(message.externalTransactionId)).body[
          'status'
        ],
        'PROCESSED',
        'estado pela API',
      );
      equal(await inboxCount(message.messageId), 1, 'inbox');

      const events = (await database.unsafe(
        `SELECT DISTINCT payload ->> 'causationId' AS causation FROM outbox_messages
       WHERE aggregate_id = $1::uuid AND payload -> 'data' ->> 'transactionId' IS NOT NULL
         AND payload -> 'data' ->> 'transactionId' <> (SELECT id::text FROM wager_transactions WHERE wallet_id = $1::uuid AND kind = 'OPENING')`,
        [wallet.id],
      )) as { causation: string }[];

      equal(
        events.map((event) => event.causation),
        [message.messageId],
        'causa dos eventos',
      );
    },
  );

  await scenario(
    'fila: a mesma mensagem entregue duas vezes tem efeito uma vez só',
    async () => {
      const wallet = await openWallet('100.00');
      const message = queueOperation(wallet, { kind: 'BET', amount: '10.00' });

      await sendToQueue(message.body, wallet.id);
      await sendToQueue(message.body, wallet.id);
      check(
        await waitFor(async () => (await balanceOf(wallet)) === '90.00'),
        'aplicada',
      );
      await Bun.sleep(1_500);
      equal(await balanceOf(wallet), '90.00', 'um débito só');
      equal((await ledgerCounts(wallet.id)).debits, 1, 'lançamentos');
      equal(await inboxCount(message.messageId), 1, 'uma linha na inbox');
    },
  );

  await scenario(
    'fila: a mesma aposta em 50 mensagens diferentes, nos três workers ao mesmo tempo, debita uma vez',
    async () => {
      const wallet = await openWallet('100.00');
      const operation = {
        kind: 'BET',
        amount: '25.00',
        externalTransactionId: unique('bet'),
      };
      const messages = Array.from({ length: 50 }, () =>
        queueOperation(wallet, operation),
      );

      await Promise.all(messages.map((message) => sendToQueue(message.body)));
      check(
        await waitFor(async () => {
          const [row] = (await database.unsafe(
            'SELECT count(*)::int AS total FROM inbox_messages WHERE message_id = ANY($1)',
            [messages.map((message) => message.messageId)],
          )) as { total: number }[];

          return row?.total === 50;
        }),
        'as 50 mensagens foram recebidas',
      );
      equal(await balanceOf(wallet), '75.00', 'saldo');
      equal((await ledgerCounts(wallet.id)).debits, 1, 'um débito');
    },
  );

  await scenario(
    'fila: cenário obrigatório com 100.00 e duas apostas de 80.00 em grupos diferentes, nos workers ao mesmo tempo',
    async () => {
      const wallet = await openWallet('100.00');
      const first = queueOperation(wallet, { kind: 'BET', amount: '80.00' });
      const second = queueOperation(wallet, { kind: 'BET', amount: '80.00' });

      await Promise.all([sendToQueue(first.body), sendToQueue(second.body)]);
      check(
        await waitFor(
          async () =>
            (await inboxCount(first.messageId)) +
              (await inboxCount(second.messageId)) ===
            2,
        ),
        'as duas foram consumidas',
      );

      const statuses = [
        String(
          (await transactionByExternalId(first.externalTransactionId)).body[
            'status'
          ],
        ),
        String(
          (await transactionByExternalId(second.externalTransactionId)).body[
            'status'
          ],
        ),
      ].sort((left, right) => left.localeCompare(right));

      equal(
        statuses,
        ['PROCESSED', 'REJECTED'],
        'uma processada e uma rejeitada',
      );
      equal(await balanceOf(wallet), '20.00', 'saldo');
      equal((await ledgerCounts(wallet.id)).debits, 1, 'um débito');

      const retryFirst = queueOperation(wallet, {
        kind: 'BET',
        amount: '80.00',
        externalTransactionId: first.externalTransactionId,
      });
      const retrySecond = queueOperation(wallet, {
        kind: 'BET',
        amount: '80.00',
        externalTransactionId: second.externalTransactionId,
      });

      await Promise.all([
        sendToQueue(retryFirst.body),
        sendToQueue(retrySecond.body),
      ]);
      check(
        await waitFor(
          async () =>
            (await inboxCount(retryFirst.messageId)) +
              (await inboxCount(retrySecond.messageId)) ===
            2,
        ),
        'os retries foram consumidos',
      );
      equal(
        (await ledgerCounts(wallet.id)).debits,
        1,
        'o retry não duplica o débito',
      );
      equal(await balanceOf(wallet), '20.00', 'saldo depois dos retries');
    },
  );

  await scenario(
    'fila e HTTP com a mesma chave: quem chega depois é replay, nos dois sentidos',
    async () => {
      const wallet = await openWallet('100.00');
      const httpFirst = {
        kind: 'BET',
        amount: '10.00',
        externalTransactionId: unique('bet'),
      };
      const http = await submit(wallet, httpFirst);
      const queued = queueOperation(wallet, httpFirst);

      await sendToQueue(queued.body, wallet.id);
      check(
        await waitFor(async () => (await inboxCount(queued.messageId)) === 1),
        'a mensagem foi consumida',
      );
      equal(
        (await ledgerCounts(wallet.id)).debits,
        1,
        'a mensagem depois do HTTP não debita de novo',
      );

      const queueFirst = queueOperation(wallet, {
        kind: 'BET',
        amount: '15.00',
        externalTransactionId: unique('bet'),
      });

      await sendToQueue(queueFirst.body, wallet.id);
      check(
        await waitFor(
          async () => (await inboxCount(queueFirst.messageId)) === 1,
        ),
        'a outra mensagem foi consumida',
      );

      const replay = await submit(wallet, {
        kind: 'BET',
        amount: '15.00',
        externalTransactionId: queueFirst.externalTransactionId,
      });

      equal(replay.status, 200, 'HTTP depois da fila');
      equal(replay.body['idempotentReplay'], true, 'é replay');
      equal(await balanceOf(wallet), '75.00', 'saldo');
      equal(
        http.body['idempotentReplay'],
        false,
        'o primeiro HTTP não era replay',
      );
    },
  );

  await scenario(
    'fila: todos os tipos pela fila seguem as mesmas regras da API',
    async () => {
      const wallet = await openWallet('100.00');
      const steps: [Operation, string][] = [];
      const bet = {
        kind: 'BET',
        amount: '30.00',
        externalTransactionId: unique('bet'),
      };
      const win = {
        kind: 'WIN',
        amount: '50.00',
        externalTransactionId: unique('win'),
        reference: bet.externalTransactionId,
      };

      steps.push([bet, '70.00'], [win, '120.00']);
      steps.push([
        { kind: 'LOSS', amount: '0.00', reference: bet.externalTransactionId },
        '120.00',
      ]);
      steps.push([
        {
          kind: 'ROLLBACK',
          amount: '50.00',
          reference: win.externalTransactionId,
        },
        '70.00',
      ]);
      steps.push([
        {
          kind: 'REFUND',
          amount: '30.00',
          reference: bet.externalTransactionId,
        },
        '100.00',
      ]);

      for (const [operation, expected] of steps) {
        const message = queueOperation(wallet, operation);

        await sendToQueue(message.body, wallet.id);
        check(
          await waitFor(
            async () => (await inboxCount(message.messageId)) === 1,
          ),
          `${operation.kind} consumido`,
        );
        equal(
          await balanceOf(wallet),
          expected,
          `saldo depois de ${operation.kind}`,
        );
      }

      const secondRefund = queueOperation(wallet, {
        kind: 'REFUND',
        amount: '30.00',
        reference: bet.externalTransactionId,
      });

      await sendToQueue(secondRefund.body, wallet.id);
      check(
        await waitFor(
          async () => (await inboxCount(secondRefund.messageId)) === 1,
        ),
        'segundo REFUND consumido',
      );
      equal(
        (await transactionByExternalId(secondRefund.externalTransactionId))
          .body['failureCode'],
        'ALREADY_REVERSED',
        'segundo REFUND',
      );
      equal(await balanceOf(wallet), '100.00', 'saldo final');
    },
  );

  await scenario(
    'fila: rejeição de negócio e referência pendente recebem ack e não vão para a DLQ',
    async () => {
      const wallet = await openWallet('10.00');
      const rejected = queueOperation(wallet, { kind: 'BET', amount: '20.00' });
      const pending = queueOperation(wallet, {
        kind: 'REFUND',
        amount: '5.00',
        reference: unique('missing'),
      });
      const currency = queueOperation(wallet, {
        kind: 'BET',
        amount: '5.00',
        currency: 'USD',
      });

      for (const message of [rejected, pending, currency]) {
        await sendToQueue(message.body, wallet.id);
      }

      check(
        await waitFor(async () => (await inboxCount(currency.messageId)) === 1),
        'consumidas',
      );
      equal(
        (await transactionByExternalId(rejected.externalTransactionId)).body[
          'failureCode'
        ],
        'INSUFFICIENT_FUNDS',
        'rejeitada',
      );
      check(
        await waitFor(
          async () =>
            (await transactionByExternalId(pending.externalTransactionId)).body[
              'failureCode'
            ] === 'REFERENCE_NOT_FOUND',
        ),
        'a pendente sem referência termina rejeitada pelo worker de pendentes',
      );
      equal(
        (await transactionByExternalId(currency.externalTransactionId)).body[
          'failureCode'
        ],
        'CURRENCY_MISMATCH',
        'moeda',
      );
      equal(await deadLetterReasons(), [], 'nada na DLQ');
    },
  );

  await scenario(
    'fila: mensagens que nunca vão dar certo vão para a DLQ na primeira tentativa, com o motivo',
    async () => {
      const wallet = await openWallet('100.00');
      const transactionsBefore = await countRows('wager_transactions');
      const conflictOperation = {
        kind: 'BET',
        amount: '1.00',
        externalTransactionId: unique('bet'),
      };

      await submit(wallet, conflictOperation);

      const sharedMessageId = unique('message');
      const firstOfShared = wagerTransactionRequested(
        {
          ...(operationBody(wallet, {
            kind: 'BET',
            amount: '2.00',
            externalTransactionId: unique('bet'),
          }) as unknown as Parameters<typeof wagerTransactionRequested>[0]),
          idempotencyKey: unique('key'),
        },
        sharedMessageId,
      );
      const secondOfShared = wagerTransactionRequested(
        {
          ...(operationBody(wallet, {
            kind: 'BET',
            amount: '3.00',
            externalTransactionId: unique('bet'),
          }) as unknown as Parameters<typeof wagerTransactionRequested>[0]),
          idempotencyKey: unique('key'),
        },
        sharedMessageId,
      );
      const bodies: [string, string][] = [
        ['not json', 'INVALID_MESSAGE'],
        [
          JSON.stringify({
            messageId: unique('m'),
            type: 'SomethingElse',
            occurredAt: new Date().toISOString(),
            data: {},
          }),
          'INVALID_MESSAGE',
        ],
        [
          queueOperation(wallet, { kind: 'OPENING', amount: '1.00' }).body,
          'INVALID_MESSAGE',
        ],
        [
          queueOperation(wallet, { kind: 'BET', amount: '1.001' }).body,
          'INVALID_AMOUNT',
        ],
        [
          queueOperation(wallet, {
            kind: 'BET',
            amount: '1.00',
            reference: 'other',
          }).body,
          'REFERENCE_NOT_ALLOWED',
        ],
        [
          queueOperation(wallet, { kind: 'REFUND', amount: '1.00' }).body,
          'REFERENCE_REQUIRED',
        ],
        [
          queueOperation(wallet, {
            kind: 'BET',
            amount: '1.00',
            walletId: crypto.randomUUID(),
          }).body,
          'WALLET_NOT_FOUND',
        ],
        [
          queueOperation(wallet, { ...conflictOperation, amount: '2.00' }).body,
          'IDEMPOTENCY_KEY_CONFLICT',
        ],
        [
          queueOperation(wallet, {
            ...conflictOperation,
            idempotencyKey: unique('key'),
          }).body,
          'EXTERNAL_TRANSACTION_CONFLICT',
        ],
        [
          queueOperation(wallet, {
            kind: 'BET',
            amount: '1.00',
            providerId: 'internal',
          }).body,
          'RESERVED_PROVIDER',
        ],
      ];

      for (const [body] of bodies) {
        await sendToQueue(body);
      }

      await sendToQueue(firstOfShared.body, 'shared');
      check(
        await waitFor(async () => (await inboxCount(sharedMessageId)) === 1),
        'a primeira mensagem do id repetido entrou',
      );
      await sendToQueue(secondOfShared.body, 'shared');

      const expected = [
        ...bodies.map(([, reason]) => reason),
        'INBOX_MESSAGE_CONFLICT',
      ].sort((left, right) => left.localeCompare(right));
      let reasons: string[] = [];

      await waitFor(async () => {
        reasons.push(...(await deadLetterReasons()));

        return reasons.length >= expected.length;
      });
      reasons = reasons.sort((left, right) => left.localeCompare(right));
      equal(reasons, expected, 'motivos na DLQ');
      equal(
        await countRows('wager_transactions'),
        transactionsBefore + 2,
        'só a aposta do HTTP e a primeira do id repetido foram gravadas',
      );
      equal(await balanceOf(wallet), '97.00', 'saldo');
    },
  );

  await scenario(
    'fila: REFUND antes da BET fica pendente, e a BET depois entra normalmente',
    async () => {
      const wallet = await openWallet('100.00');
      const betId = unique('late-bet');
      const refund = queueOperation(wallet, {
        kind: 'REFUND',
        amount: '10.00',
        reference: betId,
      });

      await sendToQueue(refund.body, wallet.id);

      const bet = queueOperation(wallet, {
        kind: 'BET',
        amount: '10.00',
        externalTransactionId: betId,
      });

      await sendToQueue(bet.body, wallet.id);
      check(
        await waitFor(async () => (await inboxCount(bet.messageId)) === 1),
        'consumidas',
      );
      check(
        await waitFor(
          async () =>
            (await transactionByExternalId(refund.externalTransactionId)).body[
              'status'
            ] === 'PROCESSED',
        ),
        'o worker de pendentes aplicou o REFUND',
      );
      equal(await balanceOf(wallet), '100.00', 'saldo');
    },
  );

  await scenario(
    'fila e HTTP ao mesmo tempo na mesma wallet: nenhum lost update',
    async () => {
      const wallet = await openWallet('200.00');
      const messages = Array.from({ length: 30 }, () =>
        queueOperation(wallet, { kind: 'BET', amount: '2.00' }),
      );

      await Promise.all([
        ...messages.map((message) => sendToQueue(message.body)),
        ...Array.from({ length: 30 }, () =>
          submit(wallet, { kind: 'BET', amount: '3.00' }),
        ),
      ]);
      check(
        await waitFor(async () => {
          const [row] = (await database.unsafe(
            'SELECT count(*)::int AS total FROM inbox_messages WHERE message_id = ANY($1)',
            [messages.map((message) => message.messageId)],
          )) as { total: number }[];

          return row?.total === 30;
        }),
        'mensagens consumidas',
      );
      equal(await balanceOf(wallet), '50.00', 'saldo');
      equal((await ledgerCounts(wallet.id)).debits, 60, 'débitos');
    },
  );

  await scenario(
    'fila: worker morto com kill -9 no meio de 200 mensagens, os outros terminam e nada duplica',
    async () => {
      const wallet = await openWallet('1000.00');
      const messages = Array.from({ length: 200 }, () =>
        queueOperation(wallet, { kind: 'BET', amount: '1.00' }),
      );

      await Promise.all(messages.map((message) => sendToQueue(message.body)));
      await waitFor(async () => (await ledgerCounts(wallet.id)).debits >= 20);

      const debitsAtKill = (await ledgerCounts(wallet.id)).debits;

      workers[0]?.kill('SIGKILL');
      await workers[0]?.exited;
      check(
        debitsAtKill > 0 && debitsAtKill < 200,
        `o worker morreu no meio: ${String(debitsAtKill)} de 200`,
      );
      console.log(
        `         ${String(debitsAtKill)} de 200 mensagens tinham sido aplicadas quando o worker morreu`,
      );
      workers[0] = startWorker();
      check(
        await waitFor(
          async () => (await ledgerCounts(wallet.id)).debits === 200,
          40_000,
        ),
        'todas aplicadas no fim',
      );
      await Bun.sleep(scenarioVisibilityTimeoutSeconds * 1_000 + 1_000);
      equal(
        (await ledgerCounts(wallet.id)).debits,
        200,
        'exatamente um débito por mensagem',
      );
      equal(await balanceOf(wallet), '800.00', 'saldo');

      const [inbox] = (await database.unsafe(
        'SELECT count(*)::int AS total FROM inbox_messages WHERE message_id = ANY($1)',
        [messages.map((message) => message.messageId)],
      )) as { total: number }[];

      equal(inbox?.total, 200, 'uma linha de inbox por mensagem');
    },
  );

  await scenario(
    'fila: SIGTERM nos workers no meio da carga, eles terminam o que estavam fazendo e saem com 0',
    async () => {
      const wallet = await openWallet('1000.00');
      const messages = Array.from({ length: 150 }, () =>
        queueOperation(wallet, { kind: 'BET', amount: '1.00' }),
      );

      await Promise.all(messages.map((message) => sendToQueue(message.body)));
      await waitFor(async () => (await ledgerCounts(wallet.id)).debits >= 20);

      const stoppedLogFiles = workers.map((worker) =>
        workerLogFiles.get(worker),
      );

      for (const worker of workers) {
        worker.kill('SIGTERM');
      }

      const exitCodes = await Promise.all(
        workers.map((worker) => worker.exited),
      );
      const debitsAtStop = (await ledgerCounts(wallet.id)).debits;

      equal(exitCodes, [0, 0, 0], 'códigos de saída');

      for (const logFile of stoppedLogFiles) {
        const text =
          logFile === undefined ? '' : await Bun.file(logFile).text();

        check(
          text.includes('Received SIGTERM, finishing the messages in progress'),
          'o worker avisou que estava terminando',
        );
      }

      check(
        debitsAtStop < 150,
        `parou no meio: ${String(debitsAtStop)} de 150`,
      );
      console.log(
        `         ${String(debitsAtStop)} de 150 mensagens tinham sido aplicadas quando os workers pararam`,
      );
      await startWorkers();
      check(
        await waitFor(
          async () => (await ledgerCounts(wallet.id)).debits === 150,
          40_000,
        ),
        'as que sobraram foram aplicadas depois',
      );
      equal(await balanceOf(wallet), '850.00', 'saldo');
    },
  );

  await scenario(
    'fila: Postgres parado enquanto mensagens chegam, os workers tentam de novo e aplicam tudo quando ele volta',
    async () => {
      const wallet = await openWallet('100.00');
      const messages = Array.from({ length: 10 }, () =>
        queueOperation(wallet, { kind: 'BET', amount: '1.00' }),
      );

      try {
        await stopPostgres();
        await Promise.all(messages.map((message) => sendToQueue(message.body)));
        await Bun.sleep(3_000);
      } finally {
        await startPostgres();
      }

      check(
        await waitFor(
          async () => (await ledgerCounts(wallet.id)).debits === 10,
          60_000,
        ),
        'as 10 foram aplicadas depois da volta',
      );
      equal(await balanceOf(wallet), '90.00', 'saldo');
      equal(await deadLetterReasons(), [], 'nada foi para a DLQ');
    },
  );

  await scenario('fila: no fim, a fila principal está vazia', async () => {
    check(
      await waitFor(
        async () => ((await scenarioQueues?.pending()) ?? []).length === 0,
      ),
      'fila principal vazia',
    );
  });
}

interface OutboxRow {
  readonly id: string;
  readonly aggregate_id: string;
  readonly payload: Json;
  readonly attempts: number;
  readonly next_attempt_at: Date | null;
  readonly published_at: Date | null;
}

async function outboxRowsOf(walletId: string): Promise<OutboxRow[]> {
  return (await database.unsafe(
    `SELECT id::text, aggregate_id::text, payload, attempts, next_attempt_at, published_at
     FROM outbox_messages
     WHERE aggregate_id::text = $1 OR payload -> 'data' ->> 'walletId' = $1
     ORDER BY occurred_at, id`,
    [walletId],
  )) as OutboxRow[];
}

async function pendingOutboxCount(): Promise<number> {
  const [row] = (await database.unsafe(
    'SELECT count(*)::int AS total FROM outbox_messages WHERE published_at IS NULL',
  )) as { total: number }[];

  return row?.total ?? 0;
}

async function everyEventPublished(walletId: string): Promise<boolean> {
  const rows = await outboxRowsOf(walletId);

  return rows.length > 0 && rows.every((row) => row.published_at !== null);
}

interface ReceivedEvent {
  readonly eventId: string;
  readonly groupId: string;
  readonly deduplicationId: string;
  readonly body: Json;
}

const receivedEvents: ReceivedEvent[] = [];

async function collectEvents(): Promise<void> {
  const messages = (await scenarioEventsQueue?.drain()) ?? [];

  receivedEvents.push(
    ...messages.map((message) => {
      const body = JSON.parse(message.Body ?? '{}') as Json;

      return {
        eventId: String(body['eventId']),
        groupId: String(message.Attributes?.MessageGroupId),
        deduplicationId: String(message.Attributes?.MessageDeduplicationId),
        body,
      };
    }),
  );
}

async function receivedEventsOf(
  rows: readonly OutboxRow[],
): Promise<ReceivedEvent[]> {
  const expectedIds = new Set(rows.map((row) => row.id));

  await collectEvents();

  return receivedEvents.filter((event) => expectedIds.has(event.eventId));
}

function eventTypesOf(received: readonly ReceivedEvent[]): string[] {
  return received
    .map((event) => String(event.body['eventType']))
    .sort((left, right) => left.localeCompare(right));
}

function checkEachEventArrivedOnce(
  rows: readonly OutboxRow[],
  received: readonly ReceivedEvent[],
): void {
  const receivedIds = received.map((event) => event.eventId);
  const missing = rows.filter((row) => !receivedIds.includes(row.id));

  equal(received.length, rows.length, 'um evento recebido por linha da outbox');
  equal(
    new Set(receivedIds).size,
    receivedIds.length,
    'nenhum evento repetido',
  );
  equal(missing.length, 0, 'nenhum evento perdido');
}

async function stopPostgres(): Promise<void> {
  const stop = Bun.spawn(['docker', 'stop', 'wagering-postgres'], {
    stdout: 'ignore',
    stderr: 'ignore',
  });

  await stop.exited;
}

async function startPostgres(): Promise<void> {
  const start = Bun.spawn(['docker', 'start', 'wagering-postgres'], {
    stdout: 'ignore',
    stderr: 'ignore',
  });

  await start.exited;
  await waitFor(async () => {
    try {
      await database.unsafe('SELECT 1');

      return true;
    } catch {
      return false;
    }
  });
}

type LoneWorkerStarter = (environment?: Record<string, string>) => Subprocess;

async function whileWorkersStopped(
  work: (startLoneWorker: LoneWorkerStarter) => Promise<void>,
): Promise<void> {
  const loneWorkers: Subprocess[] = [];
  const startLoneWorker: LoneWorkerStarter = (environment = {}) => {
    const worker = startWorker(environment);

    loneWorkers.push(worker);

    return worker;
  };

  await stopWorkers();

  try {
    await work(startLoneWorker);
  } finally {
    for (const worker of loneWorkers) {
      worker.kill('SIGKILL');
    }

    await Promise.all(loneWorkers.map((worker) => worker.exited));

    if (workers.length === 0) {
      await startWorkers();
    }
  }
}

async function outboxScenarios(): Promise<void> {
  await scenario(
    'outbox: os eventos das mensagens da fila foram todos publicados',
    async () => {
      check(
        await waitFor(async () => (await pendingOutboxCount()) === 0, 40_000),
        'nenhum evento pendente na outbox',
      );
    },
  );

  await scenario(
    'outbox: os eventos de uma BET pela API chegam uma vez na fila de eventos, com o envelope gravado, o eventId como deduplicação e o aggregateId como grupo',
    async () => {
      const wallet = await openWallet('100.00');
      const bet = await submit(wallet, { kind: 'BET', amount: '25.00' });

      equal(bet.status, 200, 'status da BET');
      check(
        await waitFor(() => everyEventPublished(wallet.id)),
        'os eventos foram marcados como publicados',
      );

      const rows = await outboxRowsOf(wallet.id);
      const received = await receivedEventsOf(rows);

      equal(rows.length, 4, 'abertura e BET, dois eventos cada');
      checkEachEventArrivedOnce(rows, received);

      for (const row of rows) {
        const event = received.find((entry) => entry.eventId === row.id);

        equal(event?.body, row.payload, `o envelope de ${row.id} é o gravado`);
        equal(event?.deduplicationId, row.id, 'deduplicação pelo eventId');
        equal(event?.groupId, row.aggregate_id, 'grupo pelo aggregateId');
        equal(row.attempts, 0, 'publicado na primeira tentativa');
      }

      equal(
        eventTypesOf(received),
        [
          'WagerTransactionProcessed',
          'WagerTransactionProcessed',
          'WalletBalanceChanged',
          'WalletBalanceChanged',
        ],
        'tipos dos eventos',
      );
    },
  );

  await scenario(
    'outbox: um pedido rejeitado publica só o WagerTransactionRejected, e um repetido não publica nada',
    async () => {
      const wallet = await openWallet('10.00');
      const operation = {
        kind: 'BET',
        amount: '50.00',
        externalTransactionId: unique('transaction'),
      };
      const rejected = await submit(wallet, operation);
      const replay = await submit(wallet, operation);

      equal(rejected.status, 422, 'status da rejeição');
      equal(replay.body['idempotentReplay'], true, 'o repetido é replay');
      check(
        await waitFor(() => everyEventPublished(wallet.id)),
        'os eventos foram publicados',
      );

      const rows = await outboxRowsOf(wallet.id);
      const received = await receivedEventsOf(rows);

      checkEachEventArrivedOnce(rows, received);
      equal(
        eventTypesOf(received),
        [
          'WagerTransactionProcessed',
          'WagerTransactionRejected',
          'WalletBalanceChanged',
        ],
        'abertura e rejeição, sem nada do replay',
      );
    },
  );

  await scenario(
    'outbox: 100 BETs simultâneas em três APIs, os três workers publicam cada evento exatamente uma vez',
    async () => {
      const wallet = await openWallet('1000.00');
      const answers = await Promise.all(
        Array.from({ length: 100 }, (_value, index) =>
          submit(
            wallet,
            { kind: 'BET', amount: '1.00' },
            instancePorts[index % instancePorts.length],
          ),
        ),
      );

      equal(
        answers.filter((answer) => answer.status === 200).length,
        100,
        'BETs processadas',
      );
      check(
        await waitFor(() => everyEventPublished(wallet.id), 40_000),
        'todos os eventos foram publicados',
      );

      const rows = await outboxRowsOf(wallet.id);

      equal(rows.length, 202, 'dois eventos por operação');
      checkEachEventArrivedOnce(rows, await receivedEventsOf(rows));
    },
  );

  await scenario(
    'outbox: fila de eventos fora do alcance, o publisher soma tentativas com backoff e publica quando ela volta',
    () =>
      whileWorkersStopped(async (startLoneWorker) => {
        const brokenWorker = startLoneWorker({
          WAGERING_EVENTS_QUEUE: `missing-events-${crypto.randomUUID()}.fifo`,
        });
        const wallet = await openWallet('100.00');

        await submit(wallet, { kind: 'BET', amount: '10.00' });
        check(
          await waitFor(async () =>
            (await outboxRowsOf(wallet.id)).every((row) => row.attempts >= 2),
          ),
          'cada evento falhou pelo menos duas vezes',
        );

        const failedRows = await outboxRowsOf(wallet.id);
        const now = Date.now();

        check(
          failedRows.every((row) => row.published_at === null),
          'nenhum evento marcado como publicado',
        );
        check(
          failedRows.every(
            (row) =>
              row.next_attempt_at !== null &&
              new Date(row.next_attempt_at).getTime() > now - 1_000,
          ),
          'cada evento tem uma próxima tentativa agendada',
        );

        brokenWorker.kill('SIGTERM');
        equal(await brokenWorker.exited, 0, 'o worker quebrado saiu com 0');
        await startWorkers();
        check(
          await waitFor(() => everyEventPublished(wallet.id), 40_000),
          'publicados quando a fila voltou',
        );

        const rows = await outboxRowsOf(wallet.id);

        checkEachEventArrivedOnce(rows, await receivedEventsOf(rows));
        console.log(
          `         tentativas antes de publicar: ${rows.map((row) => String(row.attempts)).join(', ')}`,
        );
      }),
  );

  await scenario(
    'outbox: worker morto com kill -9 no meio da publicação, outro assume depois do lease e nenhum evento se perde nem chega duplicado',
    () =>
      whileWorkersStopped(async (startLoneWorker) => {
        const wallet = await openWallet('1000.00');
        const answers = await Promise.all(
          Array.from({ length: 300 }, (_value, index) =>
            submit(
              wallet,
              { kind: 'BET', amount: '1.00' },
              instancePorts[index % instancePorts.length],
            ),
          ),
        );

        equal(
          answers.filter((answer) => answer.status === 200).length,
          300,
          'BETs processadas sem worker rodando',
        );

        const publishedCount = async () =>
          (await outboxRowsOf(wallet.id)).filter(
            (row) => row.published_at !== null,
          ).length;
        const victim = startLoneWorker();

        await waitFor(async () => (await publishedCount()) >= 20);
        victim.kill('SIGKILL');
        await victim.exited;

        const publishedAtKill = await publishedCount();

        check(
          publishedAtKill > 0 && publishedAtKill < 602,
          `o worker morreu no meio: ${String(publishedAtKill)} de 602`,
        );
        console.log(
          `         ${String(publishedAtKill)} de 602 eventos estavam publicados quando o worker morreu`,
        );
        await startWorkers();
        check(
          await waitFor(() => everyEventPublished(wallet.id), 60_000),
          'todos publicados no fim',
        );

        const rows = await outboxRowsOf(wallet.id);

        equal(rows.length, 602, 'dois eventos por operação');
        checkEachEventArrivedOnce(rows, await receivedEventsOf(rows));
      }),
  );

  await scenario(
    'outbox: SIGTERM no meio da publicação, o worker grava a rodada em andamento antes de sair',
    () =>
      whileWorkersStopped(async (startLoneWorker) => {
        const wallet = await openWallet('1000.00');
        const answers = await Promise.all(
          Array.from({ length: 300 }, (_value, index) =>
            submit(
              wallet,
              { kind: 'BET', amount: '1.00' },
              instancePorts[index % instancePorts.length],
            ),
          ),
        );

        equal(
          answers.filter((answer) => answer.status === 200).length,
          300,
          'BETs processadas sem worker rodando',
        );

        const publishedCount = async () =>
          (await outboxRowsOf(wallet.id)).filter(
            (row) => row.published_at !== null,
          ).length;
        const stopping = startLoneWorker({
          OUTBOX_LEASE_SECONDS: String(longLeaseSeconds),
        });

        await waitFor(async () => (await publishedCount()) >= 20);
        stopping.kill('SIGTERM');
        equal(await stopping.exited, 0, 'saiu com 0');

        const rows = await outboxRowsOf(wallet.id);
        const publishedAtStop = rows.filter(
          (row) => row.published_at !== null,
        ).length;
        const leasedWithoutRecord = rows.filter(
          (row) =>
            row.published_at === null &&
            row.attempts === 0 &&
            row.next_attempt_at !== null,
        );

        check(
          publishedAtStop > 0 && publishedAtStop < 602,
          `parou no meio: ${String(publishedAtStop)} de 602`,
        );
        console.log(
          `         ${String(publishedAtStop)} de 602 eventos estavam publicados quando o worker parou`,
        );
        equal(
          leasedWithoutRecord.length,
          0,
          'nenhum evento ficou reservado sem registro',
        );
        await startWorkers();
        check(
          await waitFor(() => everyEventPublished(wallet.id), 60_000),
          'os outros workers publicaram o resto',
        );
        checkEachEventArrivedOnce(rows, await receivedEventsOf(rows));
      }),
  );

  await scenario(
    'outbox: Postgres parado com os workers rodando, o publisher continua vivo e publica o que chega depois da volta',
    async () => {
      try {
        await stopPostgres();
        await Bun.sleep(3_000);
      } finally {
        await startPostgres();
      }

      check(
        workers.every((worker) => worker.exitCode === null),
        'nenhum worker caiu',
      );

      const wallet = await openWallet('100.00');
      const bet = await submit(wallet, { kind: 'BET', amount: '5.00' });

      equal(bet.status, 200, 'BET depois da volta');
      check(
        await waitFor(() => everyEventPublished(wallet.id), 40_000),
        'eventos publicados depois da volta',
      );

      const rows = await outboxRowsOf(wallet.id);

      checkEachEventArrivedOnce(rows, await receivedEventsOf(rows));
    },
  );

  await scenario(
    'outbox: o banco recusa mudar o evento gravado, despublicar ou perder tentativas',
    async () => {
      const wallet = await openWallet('10.00');

      await waitFor(() => everyEventPublished(wallet.id));

      const [row] = await outboxRowsOf(wallet.id);
      const changes = [
        [`payload = '{}'::jsonb`, 'cannot change the event it carries'],
        ["event_type = 'Other'", 'cannot change the event it carries'],
        ['published_at = NULL', 'was already published'],
        ['attempts = -1 + attempts', 'cannot lose attempts'],
      ];

      for (const [assignment, expectedMessage] of changes) {
        let message = '';

        try {
          await database.unsafe(
            `UPDATE outbox_messages SET ${String(assignment)} WHERE id = $1::uuid`,
            [row?.id],
          );
        } catch (error) {
          message = String(error);
        }

        check(
          message.includes(String(expectedMessage)),
          `${String(assignment)} recusado: ${message}`,
        );
      }
    },
  );

  await scenario(
    'outbox: no fim, nenhum evento ficou pendente e nenhum chegou duas vezes',
    async () => {
      check(
        await waitFor(async () => (await pendingOutboxCount()) === 0, 40_000),
        'outbox sem pendentes',
      );
      await collectEvents();

      const eventIds = receivedEvents.map((event) => event.eventId);

      equal(new Set(eventIds).size, eventIds.length, 'nenhum evento repetido');
    },
  );
}

async function transactionStatusOf(
  externalTransactionId: string,
): Promise<Json> {
  return (await transactionByExternalId(externalTransactionId)).body;
}

async function waitForStatus(
  externalTransactionId: string,
  status: string,
  timeoutMilliseconds = 20_000,
): Promise<boolean> {
  return waitFor(
    async () =>
      (await transactionStatusOf(externalTransactionId))['status'] === status,
    timeoutMilliseconds,
  );
}

async function referenceAttemptsOf(transactionId: string): Promise<number> {
  const [row] = (await database.unsafe(
    'SELECT reference_attempts FROM wager_transactions WHERE id = $1::uuid',
    [transactionId],
  )) as { reference_attempts: number }[];

  return row?.reference_attempts ?? -1;
}

async function pendingReferenceScenarios(): Promise<void> {
  await scenario(
    'pendente: REFUND pela API antes da BET, o worker aplica o REFUND quando a BET chega',
    async () => {
      const wallet = await openWallet('100.00');
      const betId = unique('late-bet');
      const refund = await submit(wallet, {
        kind: 'REFUND',
        amount: '10.00',
        reference: betId,
      });

      equal(refund.status, 202, 'o REFUND fica pendente');

      const bet = await submit(wallet, {
        kind: 'BET',
        amount: '10.00',
        externalTransactionId: betId,
      });

      check(
        await waitForStatus(refund.externalTransactionId, 'PROCESSED'),
        'o worker aplicou o REFUND',
      );

      const processedRefund = await transactionStatusOf(
        refund.externalTransactionId,
      );

      equal(
        processedRefund['referenceTransactionId'],
        bet.body['transactionId'],
        'o REFUND aponta para a BET',
      );
      equal(processedRefund['failureCode'], null, 'sem código de falha');
      equal(await balanceOf(wallet), '100.00', 'saldo');
      equal(
        await ledgerCounts(wallet.id),
        { debits: 1, credits: 2 },
        'lançamentos',
      );

      const events = (await database.unsafe(
        'SELECT event_type FROM outbox_messages WHERE aggregate_id = $1::uuid ORDER BY occurred_at, event_type',
        [String(refund.body['transactionId'])],
      )) as { event_type: string }[];

      equal(
        events.map((event) => event.event_type),
        ['WagerTransactionPendingReference', 'WagerTransactionProcessed'],
        'eventos do REFUND',
      );

      const replay = await submit(wallet, {
        kind: 'REFUND',
        amount: '10.00',
        reference: betId,
        externalTransactionId: refund.externalTransactionId,
      });

      equal(replay.status, 200, 'o replay depois devolve o resultado final');
      equal(replay.body['status'], 'PROCESSED', 'estado do replay');
      equal(replay.body['idempotentReplay'], true, 'é replay');
      equal(
        await ledgerCounts(wallet.id),
        { debits: 1, credits: 2 },
        'o replay não credita de novo',
      );
    },
  );

  await scenario(
    'pendente: a BET que chega acorda o REFUND que só seria tentado daqui a uma hora, e ele é aplicado em segundos',
    async () => {
      const wallet = await openWallet('100.00');
      const betId = unique('late-bet');
      const refund = await submit(wallet, {
        kind: 'REFUND',
        amount: '10.00',
        reference: betId,
      });
      const refundId = String(refund.body['transactionId']);

      await database.unsafe(
        "UPDATE wager_transactions SET next_reference_attempt_at = now() + interval '1 hour' WHERE id = $1::uuid AND status = 'PENDING_REFERENCE'",
        [refundId],
      );
      await Bun.sleep(1_000);
      equal(
        (await transactionStatusOf(refund.externalTransactionId))['status'],
        'PENDING_REFERENCE',
        'o REFUND está esperando a hora marcada',
      );

      const arrivedAt = Date.now();

      await submit(wallet, {
        kind: 'BET',
        amount: '10.00',
        externalTransactionId: betId,
      });
      check(
        await waitForStatus(refund.externalTransactionId, 'PROCESSED', 10_000),
        'aplicado sem esperar a hora marcada',
      );
      console.log(
        `         o REFUND foi aplicado ${String(Date.now() - arrivedAt)} ms depois da BET`,
      );
      equal(await balanceOf(wallet), '100.00', 'saldo');
    },
  );

  await scenario(
    'pendente: WIN, LOSS e ROLLBACK que chegam antes da referência são aplicados quando ela chega',
    async () => {
      const wallet = await openWallet('100.00');
      const betId = unique('late-bet');
      const winId = unique('late-win');
      const win = await submit(wallet, {
        kind: 'WIN',
        amount: '30.00',
        reference: betId,
        externalTransactionId: winId,
      });
      const loss = await submit(wallet, {
        kind: 'LOSS',
        amount: '0.00',
        reference: betId,
      });
      const rollback = await submit(wallet, {
        kind: 'ROLLBACK',
        amount: '30.00',
        reference: winId,
      });

      equal(
        [win.status, loss.status, rollback.status],
        [202, 202, 202],
        'os três ficam pendentes',
      );
      await submit(wallet, {
        kind: 'BET',
        amount: '20.00',
        externalTransactionId: betId,
      });

      for (const pending of [win, loss, rollback]) {
        check(
          await waitForStatus(pending.externalTransactionId, 'PROCESSED'),
          `${String(pending.body['transactionId'])} aplicado`,
        );
      }

      equal(await balanceOf(wallet), '80.00', 'BET, WIN e o ROLLBACK do WIN');
      equal(
        await ledgerCounts(wallet.id),
        { debits: 2, credits: 2 },
        'lançamentos',
      );
    },
  );

  await scenario(
    `pendente: referência que nunca chega é rejeitada com REFERENCE_NOT_FOUND depois de ${String(scenarioPendingReferenceMaximumAttempts)} tentativas, e o evento é publicado`,
    async () => {
      const wallet = await openWallet('100.00');
      const refund = await submit(wallet, {
        kind: 'REFUND',
        amount: '10.00',
        reference: unique('never-arrives'),
      });
      const transactionId = String(refund.body['transactionId']);

      check(
        await waitForStatus(refund.externalTransactionId, 'REJECTED'),
        'rejeitado depois das tentativas',
      );

      const rejected = await transactionStatusOf(refund.externalTransactionId);

      equal(rejected['failureCode'], 'REFERENCE_NOT_FOUND', 'código');
      equal(
        (rejected['balance'] as Json | null)?.['amount'],
        '100.00',
        'saldo observado na rejeição',
      );
      equal(
        await referenceAttemptsOf(transactionId),
        scenarioPendingReferenceMaximumAttempts,
        'tentativas',
      );
      equal(await balanceOf(wallet), '100.00', 'saldo intacto');
      equal(
        await ledgerCounts(wallet.id),
        { debits: 0, credits: 1 },
        'só a abertura',
      );
      check(
        await waitFor(() => everyEventPublished(wallet.id)),
        'os eventos foram publicados',
      );

      const rows = await outboxRowsOf(wallet.id);
      const received = await receivedEventsOf(rows);
      const refundEvents = received.filter(
        (event) => event.body['aggregateId'] === transactionId,
      );

      checkEachEventArrivedOnce(rows, received);
      equal(
        eventTypesOf(refundEvents),
        ['WagerTransactionPendingReference', 'WagerTransactionRejected'],
        'eventos do REFUND na fila de eventos',
      );
      equal(
        (
          refundEvents.find(
            (event) => event.body['eventType'] === 'WagerTransactionRejected',
          )?.body['data'] as Json | undefined
        )?.['failureCode'],
        'REFERENCE_NOT_FOUND',
        'código no evento',
      );
    },
  );

  await scenario(
    'pendente: referência que chega com outro valor é rejeitada com AMOUNT_MISMATCH',
    async () => {
      const wallet = await openWallet('100.00');
      const betId = unique('late-bet');
      const refund = await submit(wallet, {
        kind: 'REFUND',
        amount: '10.00',
        reference: betId,
      });

      await submit(wallet, {
        kind: 'BET',
        amount: '15.00',
        externalTransactionId: betId,
      });
      check(
        await waitForStatus(refund.externalTransactionId, 'REJECTED'),
        'rejeitado',
      );
      equal(
        (await transactionStatusOf(refund.externalTransactionId))[
          'failureCode'
        ],
        'AMOUNT_MISMATCH',
        'código',
      );
      equal(await balanceOf(wallet), '85.00', 'só a BET');
    },
  );

  await scenario(
    'pendente: WIN que passaria do maior saldo possível é rejeitado com AMOUNT_OUT_OF_RANGE, sem lançamento, e não fica preso',
    async () => {
      const wallet = await openWallet(largestBalance);
      const betId = unique('late-bet');
      const win = await submit(wallet, {
        kind: 'WIN',
        amount: '10.00',
        reference: betId,
      });

      equal(win.status, 202, 'o WIN fica pendente');
      await submit(wallet, {
        kind: 'BET',
        amount: '1.00',
        externalTransactionId: betId,
      });
      check(
        await waitForStatus(win.externalTransactionId, 'REJECTED'),
        'rejeitado em vez de ficar tentando para sempre',
      );

      const rejected = await transactionStatusOf(win.externalTransactionId);

      equal(rejected['failureCode'], 'AMOUNT_OUT_OF_RANGE', 'código');
      equal(
        (rejected['balance'] as Json | null)?.['amount'],
        '999999999999999998.99',
        'saldo observado',
      );
      equal(await balanceOf(wallet), '999999999999999998.99', 'só a BET');
      equal(
        await ledgerCounts(wallet.id),
        { debits: 1, credits: 1 },
        'nenhum lançamento do WIN',
      );
    },
  );

  await scenario(
    'pendente: referência que chega rejeitada torna a pendente REFERENCE_NOT_PROCESSED',
    async () => {
      const wallet = await openWallet('10.00');
      const betId = unique('late-bet');
      const refund = await submit(wallet, {
        kind: 'REFUND',
        amount: '50.00',
        reference: betId,
      });
      const bet = await submit(wallet, {
        kind: 'BET',
        amount: '50.00',
        externalTransactionId: betId,
      });

      equal(bet.body['failureCode'], 'INSUFFICIENT_FUNDS', 'a BET é rejeitada');
      check(
        await waitForStatus(refund.externalTransactionId, 'REJECTED'),
        'rejeitado',
      );
      equal(
        (await transactionStatusOf(refund.externalTransactionId))[
          'failureCode'
        ],
        'REFERENCE_NOT_PROCESSED',
        'código',
      );
      equal(await balanceOf(wallet), '10.00', 'saldo intacto');
    },
  );

  await scenario(
    'pendente: REFUND e ROLLBACK da mesma BET esperando juntos, só um reverte e o outro é ALREADY_REVERSED',
    async () => {
      const wallet = await openWallet('100.00');
      const betId = unique('late-bet');
      const refund = await submit(wallet, {
        kind: 'REFUND',
        amount: '25.00',
        reference: betId,
      });
      const rollback = await submit(wallet, {
        kind: 'ROLLBACK',
        amount: '25.00',
        reference: betId,
      });

      await submit(wallet, {
        kind: 'BET',
        amount: '25.00',
        externalTransactionId: betId,
      });
      check(
        await waitFor(async () => {
          const statuses = await Promise.all(
            [refund, rollback].map(
              async (pending) =>
                (await transactionStatusOf(pending.externalTransactionId))[
                  'status'
                ],
            ),
          );

          return statuses.every((status) => status !== 'PENDING_REFERENCE');
        }),
        'os dois terminaram',
      );

      const outcomes = await Promise.all(
        [refund, rollback].map((pending) =>
          transactionStatusOf(pending.externalTransactionId),
        ),
      );

      equal(
        outcomes
          .map((outcome) => String(outcome['failureCode'] ?? outcome['status']))
          .sort((left, right) => left.localeCompare(right)),
        ['ALREADY_REVERSED', 'PROCESSED'],
        'um processado e um ALREADY_REVERSED',
      );
      equal(await balanceOf(wallet), '100.00', 'saldo');
      equal(
        await ledgerCounts(wallet.id),
        { debits: 1, credits: 2 },
        'uma reversão só',
      );
    },
  );

  await scenario(
    'pendente: 60 REFUNDs antes das BETs em três APIs, os três workers disputam as pendentes e aplicam cada uma exatamente uma vez',
    () =>
      whileWorkersStopped(async () => {
        const wallet = await openWallet('1000.00');
        const betIds = Array.from({ length: 60 }, () => unique('late-bet'));
        const refunds = await Promise.all(
          betIds.map((betId, index) =>
            submit(
              wallet,
              { kind: 'REFUND', amount: '5.00', reference: betId },
              instancePorts[index % instancePorts.length],
            ),
          ),
        );

        equal(
          refunds.filter((refund) => refund.status === 202).length,
          60,
          'todos pendentes',
        );
        await Promise.all(
          betIds.map((betId, index) =>
            submit(
              wallet,
              { kind: 'BET', amount: '5.00', externalTransactionId: betId },
              instancePorts[index % instancePorts.length],
            ),
          ),
        );
        await startWorkers();
        check(
          await waitFor(
            async () => (await ledgerCounts(wallet.id)).credits === 61,
            40_000,
          ),
          'todos os REFUNDs aplicados',
        );
        await Bun.sleep(1_500);
        equal(
          await ledgerCounts(wallet.id),
          { debits: 60, credits: 61 },
          'um crédito por REFUND',
        );
        equal(await balanceOf(wallet), '1000.00', 'saldo');
      }),
  );

  await scenario(
    'pendente: worker morto com kill -9 no meio do reprocessamento, os outros assumem depois do lease e nada duplica',
    () =>
      whileWorkersStopped(async (startLoneWorker) => {
        const wallet = await openWallet('1000.00');
        const betIds = Array.from({ length: 150 }, () => unique('late-bet'));

        await Promise.all(
          betIds.map((betId, index) =>
            submit(
              wallet,
              { kind: 'REFUND', amount: '2.00', reference: betId },
              instancePorts[index % instancePorts.length],
            ),
          ),
        );
        await Promise.all(
          betIds.map((betId, index) =>
            submit(
              wallet,
              { kind: 'BET', amount: '2.00', externalTransactionId: betId },
              instancePorts[index % instancePorts.length],
            ),
          ),
        );

        const victim = startLoneWorker();

        await waitFor(
          async () => (await ledgerCounts(wallet.id)).credits >= 21,
        );
        victim.kill('SIGKILL');
        await victim.exited;

        const refundsAtKill = (await ledgerCounts(wallet.id)).credits - 1;

        check(
          refundsAtKill > 0 && refundsAtKill < 150,
          `o worker morreu no meio: ${String(refundsAtKill)} de 150`,
        );
        console.log(
          `         ${String(refundsAtKill)} de 150 REFUNDs estavam aplicados quando o worker morreu`,
        );
        await startWorkers();
        check(
          await waitFor(
            async () => (await ledgerCounts(wallet.id)).credits === 151,
            60_000,
          ),
          'todos aplicados no fim',
        );
        await Bun.sleep(2_500);
        equal(
          await ledgerCounts(wallet.id),
          { debits: 150, credits: 151 },
          'um crédito por REFUND',
        );
        equal(await balanceOf(wallet), '1000.00', 'saldo');
      }),
  );

  await scenario(
    'pendente: Postgres parado com os workers rodando, o worker de pendentes continua vivo e aplica depois da volta',
    async () => {
      try {
        await stopPostgres();
        await Bun.sleep(3_000);
      } finally {
        await startPostgres();
      }

      await Promise.all(instancePorts.map((port) => waitUntilReady(port)));
      check(
        workers.every((worker) => worker.exitCode === null),
        'nenhum worker caiu',
      );

      const wallet = await openWallet('100.00');
      const betId = unique('late-bet');
      const refund = await submit(wallet, {
        kind: 'REFUND',
        amount: '10.00',
        reference: betId,
      });

      await submit(wallet, {
        kind: 'BET',
        amount: '10.00',
        externalTransactionId: betId,
      });
      check(
        await waitForStatus(refund.externalTransactionId, 'PROCESSED', 40_000),
        'aplicado depois da volta',
      );
      equal(await balanceOf(wallet), '100.00', 'saldo');
    },
  );
}

function metricValueIn(
  text: string,
  name: string,
  labels: Record<string, string> = {},
): number {
  return text
    .split('\n')
    .filter(
      (line) => line.startsWith(`${name}{`) || line.startsWith(`${name} `),
    )
    .filter((line) =>
      Object.entries(labels).every(([label, value]) =>
        line.includes(`${label}="${value}"`),
      ),
    )
    .reduce((sum, line) => sum + Number(line.split(' ').at(-1)), 0);
}

async function metricsOf(port: number): Promise<string> {
  return (await fetch(`http://localhost:${String(port)}/metrics`)).text();
}

async function workerMetric(
  name: string,
  labels: Record<string, string> = {},
): Promise<number> {
  const texts = await Promise.all(
    workers.map((worker) => metricsOf(workerPorts.get(worker) ?? 0)),
  );

  return texts.reduce(
    (sum, text) => sum + metricValueIn(text, name, labels),
    0,
  );
}

function jsonLinesIn(text: string): { lines: Json[]; broken: string[] } {
  const lines: Json[] = [];
  const broken: string[] = [];

  for (const line of text.split('\n')) {
    if (line.trim().length === 0) {
      continue;
    }

    try {
      lines.push(JSON.parse(line) as Json);
    } catch {
      broken.push(line);
    }
  }

  return { lines, broken };
}

async function observabilityScenarios(): Promise<void> {
  await scenario(
    'observabilidade: a API conta as transações por status, as duplicatas e a latência, e o log traz os ids sem o valor',
    async () => {
      const [port = instancePorts[0]] = instancePorts;
      const before = await metricsOf(port);
      const wallet = await openWallet('100.00');
      const processed = await submit(
        wallet,
        { kind: 'BET', amount: '31.00', externalTransactionId: unique('bet') },
        port,
      );
      const replayed = await submit(
        wallet,
        {
          kind: 'BET',
          amount: '31.00',
          externalTransactionId: processed.externalTransactionId,
        },
        port,
      );
      const correlationId = unique('correlation');
      const rejectedBody = operationBody(wallet, {
        kind: 'BET',
        amount: '900.00',
      });
      const rejected = await call(
        'POST',
        '/wagering/transactions',
        {
          body: rejectedBody,
          headers: {
            'idempotency-key': `provider-a:${String(rejectedBody['externalTransactionId'])}`,
            'x-correlation-id': correlationId,
          },
        },
        port,
      );
      const after = await metricsOf(port);
      const delta = (name: string, labels: Record<string, string> = {}) =>
        metricValueIn(after, name, labels) -
        metricValueIn(before, name, labels);

      equal(replayed.body['idempotentReplay'], true, 'o replay');
      equal(rejected.status, 422, 'a rejeição');
      equal(
        delta('wagering_transactions_total', {
          channel: 'http',
          kind: 'BET',
          status: 'PROCESSED',
        }),
        1,
        'uma processada',
      );
      equal(
        delta('wagering_transactions_total', {
          channel: 'http',
          kind: 'BET',
          status: 'REJECTED',
        }),
        1,
        'uma rejeitada',
      );
      equal(
        delta('wagering_duplicates_total', { type: 'idempotent_replay' }),
        1,
        'um replay contado como duplicata',
      );
      check(
        delta('wagering_transaction_processing_seconds_count', {
          channel: 'http',
        }) >= 3,
        'a latência de cada submissão foi medida',
      );

      await Bun.sleep(200);

      const { lines } = jsonLinesIn(
        await Bun.file(instanceLogFiles.get(port) ?? '').text(),
      );
      const correlated = lines.filter(
        (line) => line['correlationId'] === correlationId,
      );

      equal(
        correlated.map((line) => line['message']),
        ['Wager transaction submitted', 'HTTP request finished'],
        'os logs da requisição levam o correlationId',
      );
      equal(
        correlated[0]?.['transactionId'],
        rejected.body['transactionId'],
        'o log da transação leva o transactionId',
      );
      equal(correlated[0]?.['walletId'], wallet.id, 'e o walletId');
      equal(correlated[0]?.['providerId'], 'provider-a', 'e o providerId');
      equal(
        correlated[0]?.['failureCode'],
        'INSUFFICIENT_FUNDS',
        'e o código da rejeição',
      );
      check(
        !JSON.stringify(correlated).includes('900.00'),
        'o valor da aposta não aparece no log',
      );
    },
  );

  await scenario(
    'observabilidade: os workers contam a fila, as entregas repetidas, os retries, a DLQ e o atraso da outbox, e o log traz o messageId',
    async () => {
      const before = {
        queued: await workerMetric('wagering_transactions_total', {
          channel: 'queue',
        }),
        redeliveries: await workerMetric('wagering_duplicates_total', {
          type: 'inbox_redelivery',
        }),
        deadLetters: await workerMetric('wagering_dead_letter_messages_total', {
          reason: 'INVALID_MESSAGE',
        }),
        pendingRetries: await workerMetric('wagering_retries_total', {
          source: 'pending_reference',
        }),
        published: await workerMetric('outbox_publication_lag_seconds_count'),
      };
      const wallet = await openWallet('100.00');
      const message = queueOperation(wallet, { kind: 'BET', amount: '7.00' });

      await sendToQueue(message.body, wallet.id);
      await sendToQueue(message.body, wallet.id);
      await sendToQueue('not json');
      await submit(wallet, {
        kind: 'REFUND',
        amount: '7.00',
        reference: unique('never-arrives'),
      });
      check(
        await waitFor(
          async () =>
            (await workerMetric('wagering_duplicates_total', {
              type: 'inbox_redelivery',
            })) > before.redeliveries,
        ),
        'a entrega repetida foi contada',
      );
      check(
        await waitFor(
          async () =>
            (await workerMetric('wagering_retries_total', {
              source: 'pending_reference',
            })) > before.pendingRetries,
        ),
        'os retries do worker de pendentes foram contados',
      );
      check(
        await waitFor(
          async () =>
            (await workerMetric('wagering_dead_letter_messages_total', {
              reason: 'INVALID_MESSAGE',
            })) > before.deadLetters,
        ),
        'a mensagem quebrada foi contada na DLQ',
      );
      check(
        await waitFor(
          async () =>
            (await workerMetric('outbox_publication_lag_seconds_count')) >
            before.published,
        ),
        'o atraso da publicação foi medido',
      );
      equal(
        (await workerMetric('wagering_transactions_total', {
          channel: 'queue',
        })) - before.queued,
        1,
        'uma transação pela fila, a repetida conta como duplicata',
      );
      check(
        (
          await metricsOf(workerPorts.get(workers[0] as Subprocess) ?? 0)
        ).includes('outbox_oldest_pending_event_age_seconds'),
        'o worker expõe a idade do evento mais antigo da outbox',
      );

      const workerLines = (
        await Promise.all(
          workers.map(async (worker) =>
            jsonLinesIn(
              await Bun.file(workerLogFiles.get(worker) ?? '').text(),
            ),
          ),
        )
      ).flatMap((parsed) => parsed.lines);
      const submissionLog = workerLines.find(
        (line) =>
          line['messageId'] === message.messageId &&
          line['message'] === 'Wager transaction submitted',
      );

      equal(
        submissionLog?.['channel'],
        'queue',
        'o log da fila leva o messageId',
      );
      equal(submissionLog?.['walletId'], wallet.id, 'e o walletId');
    },
  );

  await scenario(
    'observabilidade: cada worker responde live e ready na própria porta',
    async () => {
      for (const worker of workers) {
        const port = workerPorts.get(worker) ?? 0;
        const live = await fetch(
          `http://localhost:${String(port)}/health/live`,
        );
        const ready = await fetch(
          `http://localhost:${String(port)}/health/ready`,
        );

        equal(
          [live.status, ready.status],
          [200, 200],
          `health do worker na porta ${String(port)}`,
        );
      }
    },
  );
}

async function logScenarios(): Promise<void> {
  await scenario(
    'observabilidade: toda linha de log das APIs e dos workers é JSON, e nenhuma traz um campo de dinheiro ou o corpo de um pedido',
    async () => {
      const logFiles = readdirSync(processLogDirectory).map((name) =>
        join(processLogDirectory, name),
      );
      let lineCount = 0;
      const broken: string[] = [];
      const leaking: string[] = [];

      for (const logFile of logFiles) {
        const parsed = jsonLinesIn(await Bun.file(logFile).text());

        lineCount += parsed.lines.length;
        broken.push(...parsed.broken);
        leaking.push(
          ...parsed.lines
            .filter((line) =>
              ['money', 'amount', 'body', 'payload', 'balance'].some(
                (field) => field in line,
              ),
            )
            .map((line) => JSON.stringify(line)),
        );
      }

      console.log(
        `         ${String(lineCount)} linhas de log em ${String(logFiles.length)} processos`,
      );
      check(lineCount > 0, 'há linhas de log');
      equal(broken.slice(0, 3), [], 'linhas que não são JSON');
      equal(leaking.slice(0, 3), [], 'linhas com dinheiro ou corpo de pedido');
    },
  );
}

async function main(): Promise<void> {
  console.log(
    'Preparando o banco de testes e subindo três instâncias da API...',
  );
  await migrateTestDatabase();
  await startInstances();

  try {
    await healthScenarios();
    await walletScenarios();
    await submissionScenarios();
    await queryScenarios();
    await reconciliationScenarios();
    await edgeCaseScenarios();
    await idempotencyDetailScenarios();
    await referenceKindScenarios();
    await ledgerDetailScenarios();
    await httpDetailScenarios();
    await concurrencyScenarios();
    await persistenceScenarios();
    await crashScenarios();
    queueClient = createTestQueueClient();
    scenarioQueues = await TemporaryQueues.create(queueClient, {
      maximumReceiveCount: 5,
      visibilityTimeoutSeconds: scenarioVisibilityTimeoutSeconds,
    });
    scenarioEventsQueue = await TemporaryEventsQueue.create(queueClient);
    await startWorkers();
    await queueScenarios();
    await pendingReferenceScenarios();
    await observabilityScenarios();
    await outboxScenarios();
    await stopWorkers();
    await infrastructureFailureScenarios();
    await databaseInvariantScenarios();
    await logScenarios();
  } finally {
    await stopWorkers();
    await stopInstances();
    await scenarioQueues?.delete();
    await scenarioEventsQueue?.delete();
    queueClient?.destroy();
    await database.close();
  }

  const failed = results.filter((result) => result.failures.length > 0);

  console.log('');
  console.log(
    `${String(results.length - failed.length)} de ${String(results.length)} cenários passaram`,
  );

  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

await main();
