import { DeleteMessageCommand, type SQSClient } from '@aws-sdk/client-sqs';
import type { LoggerService } from '@nestjs/common';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  setDefaultTimeout,
} from 'bun:test';
import { SqsQueuePoller } from '../../../infrastructure/messaging/sqs-queue-poller.js';
import { SystemClock } from '../../../infrastructure/system/system-clock.js';
import { TimeOrderedIdentifierGenerator } from '../../../infrastructure/system/time-ordered-identifier-generator.js';
import { WagerTransactionConsumer } from '../../../src/modules/wagering/adapters/inbound/messaging/wager-transaction-consumer.js';
import { RecordWagerTransactionFailureUseCase } from '../../../src/modules/wagering/application/use-cases/record-wager-transaction-failure/record-wager-transaction-failure.use-case.js';
import type {
  SubmitWagerTransactionCommand,
  SubmitWagerTransactionUseCase,
} from '../../../src/modules/wagering/application/use-cases/submit-wager-transaction/submit-wager-transaction.use-case.js';
import type { Wallet } from '../../../src/modules/wallet/domain/entities/wallet.js';
import { TemporarilyUnavailableError } from '../../../src/shared/application/errors/temporarily-unavailable.error.js';
import {
  RecordingTelemetry,
  RecordingLogContext,
} from '../../support/recording-telemetry.js';
import { rejectionOf } from '../../support/rejection.js';
import {
  createTestQueueClient,
  TemporaryQueues,
  wagerTransactionRequested,
} from '../../support/temporary-queues.js';
import { WageringTestApplication } from '../../support/wagering-test-application.js';

const maximumReceiveCount = 3;
const queueWaitingTestTimeoutMilliseconds = 30_000;

setDefaultTimeout(queueWaitingTestTimeoutMilliseconds);

const silentLogger: LoggerService = {
  log: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

let application: WageringTestApplication;
let client: SQSClient;
let queues: TemporaryQueues;
let recordFailure: RecordWagerTransactionFailureUseCase;

beforeAll(async () => {
  application = await WageringTestApplication.start();
  client = createTestQueueClient();
  recordFailure = new RecordWagerTransactionFailureUseCase(
    application.unitOfWork,
    new SystemClock(),
    new TimeOrderedIdentifierGenerator(),
  );
});

afterAll(async () => {
  client.destroy();
  await application.stop();
});

afterEach(async () => {
  await queues.delete();
});

async function freshQueues(visibilityTimeoutSeconds = 1): Promise<void> {
  queues = await TemporaryQueues.create(client, {
    maximumReceiveCount,
    visibilityTimeoutSeconds,
  });
}

function poller(
  submit: SubmitWagerTransactionUseCase = application.submitWagerTransaction,
  queueClient: SQSClient = client,
): SqsQueuePoller {
  return new SqsQueuePoller(
    queueClient,
    new WagerTransactionConsumer(
      submit,
      recordFailure,
      { maximumReceiveCount, retryBaseDelaySeconds: 0 },
      silentLogger,
      new RecordingTelemetry(),
      new RecordingLogContext(),
    ),
    {
      queueName: queues.queueName,
      deadLetterQueueName: queues.deadLetterQueueName,
      waitTimeSeconds: 1,
      batchSize: 10,
      pauseAfterFailureMilliseconds: 50,
    },
    silentLogger,
  );
}

function bet(
  wallet: Wallet,
  amount = '25.00',
  overrides: Record<string, string> = {},
) {
  const externalTransactionId = `transaction-${crypto.randomUUID()}`;

  return {
    providerId: 'provider-a',
    externalTransactionId,
    idempotencyKey: `provider-a:${externalTransactionId}`,
    playerId: wallet.playerId,
    walletId: wallet.id,
    roundId: 'round-1',
    gameId: 'fortune-chimp',
    kind: 'BET',
    money: { amount, currency: 'BRL' },
    ...overrides,
  };
}

async function inboxRows(messageId: string) {
  return application.inspector.query(
    'SELECT * FROM inbox_messages WHERE message_id = $1',
    [messageId],
  );
}

async function pollUntilEmpty(queuePoller: SqsQueuePoller, rounds = 6) {
  for (let round = 0; round < rounds; round += 1) {
    await queuePoller.pollOnce();
  }
}

describe('Wager transaction worker against MiniStack and PostgreSQL', () => {
  it('processes a message, records it in the inbox and removes it from the queue', async () => {
    await freshQueues();

    const wallet = await application.openWalletWith('100.00');
    const message = wagerTransactionRequested(bet(wallet));

    await queues.send(message.body, wallet.id);

    expect(await poller().pollOnce()).toBe(1);

    const summary = await application.inspector.ledgerSummary(wallet.id);

    expect(summary.balance).toBe('75.00');
    expect(summary.debits).toBe(1);

    const [inbox] = await inboxRows(message.messageId);

    expect(inbox?.['consumer_name']).toBe('wager-transactions-consumer');
    expect(inbox?.['processed_at']).not.toBeNull();
    expect(await queues.pending()).toHaveLength(0);
    expect(await queues.deadLetters()).toHaveLength(0);
  });

  it('writes the message id as the causation of the events', async () => {
    await freshQueues();

    const wallet = await application.openWalletWith('100.00');
    const message = wagerTransactionRequested(bet(wallet));

    await queues.send(message.body, wallet.id);

    await poller().pollOnce();

    const events = await application.inspector.query(
      `SELECT payload ->> 'causationId' AS causation, payload ->> 'correlationId' AS correlation
       FROM outbox_messages WHERE aggregate_id = $1::uuid`,
      [wallet.id],
    );

    expect(events.at(-1)).toEqual({
      causation: message.messageId,
      correlation: message.messageId,
    });
  });

  it('applies a message delivered twice only once', async () => {
    await freshQueues();

    const wallet = await application.openWalletWith('100.00');
    const message = wagerTransactionRequested(bet(wallet));

    await queues.send(message.body, wallet.id);
    await queues.send(message.body, wallet.id);

    await pollUntilEmpty(poller(), 2);

    expect((await application.inspector.ledgerSummary(wallet.id)).debits).toBe(
      1,
    );
    expect(await inboxRows(message.messageId)).toHaveLength(1);
    expect(await queues.pending()).toHaveLength(0);
    expect(await queues.deadLetters()).toHaveLength(0);
  });

  it('does not repeat the effect when the worker dies after the commit and before the ack', async () => {
    await freshQueues(1);

    const wallet = await application.openWalletWith('100.00');
    const message = wagerTransactionRequested(bet(wallet));

    await queues.send(message.body, wallet.id);

    const crashingClient = {
      send: (command: unknown, options?: unknown) => {
        if (command instanceof DeleteMessageCommand) {
          return Promise.reject(new Error('the process died before the ack'));
        }

        return client.send(command as never, options as never);
      },
    } as unknown as SQSClient;

    await poller(application.submitWagerTransaction, crashingClient).pollOnce();
    expect((await application.inspector.ledgerSummary(wallet.id)).debits).toBe(
      1,
    );
    await Bun.sleep(1_200);
    await pollUntilEmpty(poller(), 2);

    expect((await application.inspector.ledgerSummary(wallet.id)).debits).toBe(
      1,
    );
    expect((await application.inspector.ledgerSummary(wallet.id)).balance).toBe(
      '75.00',
    );
    expect(await queues.pending()).toHaveLength(0);
    expect(await queues.deadLetters()).toHaveLength(0);
  });

  it('acknowledges a business rejection, which stays recorded', async () => {
    await freshQueues();

    const wallet = await application.openWalletWith('10.00');
    const message = wagerTransactionRequested(bet(wallet, '20.00'));

    await queues.send(message.body, wallet.id);

    await poller().pollOnce();

    const [transaction] = await application.inspector.query(
      "SELECT status, failure_code FROM wager_transactions WHERE wallet_id = $1 AND kind = 'BET'",
      [wallet.id],
    );

    expect(transaction).toEqual({
      status: 'REJECTED',
      failure_code: 'INSUFFICIENT_FUNDS',
    });
    expect(await queues.pending()).toHaveLength(0);
    expect(await queues.deadLetters()).toHaveLength(0);
  });

  it('acknowledges a transaction that waits for its reference', async () => {
    await freshQueues();

    const wallet = await application.openWalletWith('10.00');
    const message = wagerTransactionRequested(
      bet(wallet, '5.00', {
        kind: 'REFUND',
        referenceExternalTransactionId: 'missing-bet',
      }),
    );

    await queues.send(message.body, wallet.id);

    await poller().pollOnce();

    const [transaction] = await application.inspector.query(
      "SELECT status FROM wager_transactions WHERE wallet_id = $1 AND kind = 'REFUND'",
      [wallet.id],
    );

    expect(transaction?.['status']).toBe('PENDING_REFERENCE');
    expect(await queues.pending()).toHaveLength(0);
  });

  it.each([
    ['text that is not json', () => 'not json', 'INVALID_MESSAGE'],
    [
      'an opening',
      (wallet: Wallet) =>
        wagerTransactionRequested(bet(wallet, '1.00', { kind: 'OPENING' }))
          .body,
      'INVALID_MESSAGE',
    ],
    [
      'a wallet that does not exist',
      (wallet: Wallet) =>
        wagerTransactionRequested(
          bet(wallet, '1.00', { walletId: crypto.randomUUID() }),
        ).body,
      'WALLET_NOT_FOUND',
    ],
    [
      'a bet with a reference',
      (wallet: Wallet) =>
        wagerTransactionRequested(
          bet(wallet, '1.00', { referenceExternalTransactionId: 'other' }),
        ).body,
      'REFERENCE_NOT_ALLOWED',
    ],
  ])(
    'moves %s to the dead letter queue on the first try and stores nothing',
    async (_description, bodyOf, reason) => {
      await freshQueues();

      const wallet = await application.openWalletWith('10.00');
      const transactionsBefore =
        await application.inspector.countRows('wager_transactions');

      await queues.send(bodyOf(wallet), wallet.id);

      await poller().pollOnce();

      const deadLetters = await queues.deadLetters();

      expect(deadLetters).toHaveLength(1);
      expect(
        deadLetters[0]?.MessageAttributes?.['failureReason']?.StringValue,
      ).toBe(reason);
      expect(await queues.pending()).toHaveLength(0);
      expect(await application.inspector.countRows('wager_transactions')).toBe(
        transactionsBefore,
      );
    },
  );

  it('moves a conflicting idempotency key to the dead letter queue', async () => {
    await freshQueues();

    const wallet = await application.openWalletWith('100.00');
    const first = bet(wallet, '10.00');

    await queues.send(wagerTransactionRequested(first).body, wallet.id);
    await queues.send(
      wagerTransactionRequested({
        ...first,
        money: { amount: '11.00', currency: 'BRL' },
      }).body,
      wallet.id,
    );

    await pollUntilEmpty(poller(), 2);

    const deadLetters = await queues.deadLetters();

    expect(
      deadLetters.map(
        (message) => message.MessageAttributes?.['failureReason']?.StringValue,
      ),
    ).toEqual(['IDEMPOTENCY_KEY_CONFLICT']);
    expect((await application.inspector.ledgerSummary(wallet.id)).balance).toBe(
      '90.00',
    );
  });

  it('moves a message id that comes back with another content to the dead letter queue', async () => {
    await freshQueues();

    const wallet = await application.openWalletWith('100.00');
    const messageId = `message-${crypto.randomUUID()}`;

    await queues.send(
      wagerTransactionRequested(bet(wallet, '10.00'), messageId).body,
      wallet.id,
    );
    await queues.send(
      wagerTransactionRequested(bet(wallet, '10.00'), messageId).body,
      wallet.id,
    );

    await pollUntilEmpty(poller(), 2);

    const deadLetters = await queues.deadLetters();

    expect(
      deadLetters.map(
        (message) => message.MessageAttributes?.['failureReason']?.StringValue,
      ),
    ).toEqual(['INBOX_MESSAGE_CONFLICT']);
    expect((await application.inspector.ledgerSummary(wallet.id)).debits).toBe(
      1,
    );
  });

  it('retries a temporary failure and processes the message once the database answers', async () => {
    await freshQueues();

    const wallet = await application.openWalletWith('100.00');
    let attempts = 0;
    const flaky = {
      execute: (command: SubmitWagerTransactionCommand) => {
        attempts += 1;

        return attempts < maximumReceiveCount
          ? Promise.reject(
              new TemporarilyUnavailableError('database', new Error('down')),
            )
          : application.submitWagerTransaction.execute(command);
      },
    } as unknown as SubmitWagerTransactionUseCase;
    await queues.send(wagerTransactionRequested(bet(wallet)).body, wallet.id);

    await pollUntilEmpty(poller(flaky), 4);

    expect(attempts).toBe(maximumReceiveCount);
    expect((await application.inspector.ledgerSummary(wallet.id)).balance).toBe(
      '75.00',
    );
    expect(await queues.pending()).toHaveLength(0);
    expect(await queues.deadLetters()).toHaveLength(0);
  });

  it('records the transaction as failed and moves it to the dead letter queue when the attempts run out', async () => {
    await freshQueues();

    const wallet = await application.openWalletWith('100.00');
    let attempts = 0;
    const broken = {
      execute: () => {
        attempts += 1;

        return Promise.reject(new Error('a bug that never goes away'));
      },
    } as unknown as SubmitWagerTransactionUseCase;
    const payload = bet(wallet);
    const message = wagerTransactionRequested(payload);

    await queues.send(message.body, wallet.id);

    await pollUntilEmpty(poller(broken), 4);

    expect(attempts).toBe(maximumReceiveCount);

    const [transaction] = await application.inspector.query(
      'SELECT status, failure_code FROM wager_transactions WHERE external_transaction_id = $1',
      [payload.externalTransactionId],
    );

    expect(transaction).toEqual({
      status: 'FAILED',
      failure_code: 'PROCESSING_FAILED',
    });
    expect(
      (await inboxRows(message.messageId))[0]?.['processed_at'],
    ).not.toBeNull();

    const deadLetters = await queues.deadLetters();

    expect(
      deadLetters.map(
        (dead) => dead.MessageAttributes?.['failureReason']?.StringValue,
      ),
    ).toEqual(['PROCESSING_FAILED']);
    expect((await application.inspector.ledgerSummary(wallet.id)).balance).toBe(
      '100.00',
    );

    await queues.send(message.body, wallet.id);
    await pollUntilEmpty(poller(), 1);
    expect(await queues.pending()).toHaveLength(0);
    expect((await application.inspector.ledgerSummary(wallet.id)).balance).toBe(
      '100.00',
    );
  });

  it('finishes the message in progress and gives the others back when it stops', async () => {
    await freshQueues(30);

    const wallet = await application.openWalletWith('100.00');
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started: () => void = () => undefined;
    const firstStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const slow = {
      execute: async (command: SubmitWagerTransactionCommand) => {
        started();
        await gate;

        return application.submitWagerTransaction.execute(command);
      },
    } as unknown as SubmitWagerTransactionUseCase;

    for (let index = 0; index < 5; index += 1) {
      await queues.send(
        wagerTransactionRequested(bet(wallet, '1.00')).body,
        wallet.id,
      );
    }

    const stopping = poller(slow);

    await stopping.start();
    await firstStarted;

    const stopped = stopping.stop();

    release();
    await stopped;

    expect(stopping.isRunning).toBe(false);
    expect((await application.inspector.ledgerSummary(wallet.id)).debits).toBe(
      1,
    );
    await pollUntilEmpty(poller(), 3);
    expect((await application.inspector.ledgerSummary(wallet.id)).debits).toBe(
      5,
    );
    expect((await application.inspector.ledgerSummary(wallet.id)).balance).toBe(
      '95.00',
    );
  });

  it('stops quickly while it waits for messages', async () => {
    await freshQueues();

    const idle = poller();

    await idle.start();
    await Bun.sleep(100);

    const startedAt = Date.now();

    await idle.stop();

    expect(Date.now() - startedAt).toBeLessThan(1_500);
  });

  it('starts only once even when asked twice', async () => {
    await freshQueues();

    const twice = poller();

    await twice.start();
    await twice.start();

    expect(twice.isRunning).toBe(true);
    await twice.stop();
  });

  it('refuses to start when the queue does not exist', async () => {
    await freshQueues();

    const missing = new SqsQueuePoller(
      client,
      new WagerTransactionConsumer(
        application.submitWagerTransaction,
        recordFailure,
        { maximumReceiveCount, retryBaseDelaySeconds: 0 },
        silentLogger,
        new RecordingTelemetry(),
        new RecordingLogContext(),
      ),
      {
        queueName: `missing-${crypto.randomUUID()}.fifo`,
        deadLetterQueueName: queues.deadLetterQueueName,
        waitTimeSeconds: 1,
        batchSize: 10,
        pauseAfterFailureMilliseconds: 50,
      },
      silentLogger,
    );

    expect(await rejectionOf(missing.start())).toBeInstanceOf(Error);
    expect(missing.isRunning).toBe(false);
  });

  it('keeps polling after a receive failure', async () => {
    await freshQueues();

    const wallet = await application.openWalletWith('100.00');
    let failures = 0;
    const unstable = {
      send: (command: unknown, options?: unknown) => {
        if (
          command?.constructor?.name === 'ReceiveMessageCommand' &&
          failures < 2
        ) {
          failures += 1;

          return Promise.reject(new Error('sqs is down'));
        }

        return client.send(command as never, options as never);
      },
    } as unknown as SQSClient;
    await queues.send(wagerTransactionRequested(bet(wallet)).body, wallet.id);

    const resilient = poller(application.submitWagerTransaction, unstable);

    await resilient.start();

    for (let attempt = 0; attempt < 50; attempt += 1) {
      if ((await application.inspector.ledgerSummary(wallet.id)).debits === 1) {
        break;
      }

      await Bun.sleep(100);
    }

    await resilient.stop();

    expect(failures).toBe(2);
    expect((await application.inspector.ledgerSummary(wallet.id)).debits).toBe(
      1,
    );
  });
});
