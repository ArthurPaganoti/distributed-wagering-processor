import { createHash } from 'node:crypto';
import type { LoggerService } from '@nestjs/common';
import { beforeEach, describe, expect, it } from 'bun:test';
import { InboxMessageConflictError } from '../../../../../../../src/integration/application/errors/inbox-message-conflict.error.js';
import {
  maximumRetryDelaySeconds,
  permanentFailureCodes,
  WagerTransactionConsumer,
  wagerTransactionsConsumerName,
} from '../../../../../../../src/modules/wagering/adapters/inbound/messaging/wager-transaction-consumer.js';
import { parseWagerTransactionRequested } from '../../../../../../../src/modules/wagering/adapters/inbound/messaging/wager-transaction-requested.message.js';
import type { RecordWagerTransactionFailureUseCase } from '../../../../../../../src/modules/wagering/application/use-cases/record-wager-transaction-failure/record-wager-transaction-failure.use-case.js';
import type {
  SubmitWagerTransactionCommand,
  SubmitWagerTransactionUseCase,
} from '../../../../../../../src/modules/wagering/application/use-cases/submit-wager-transaction/submit-wager-transaction.use-case.js';
import { InvalidRequestError } from '../../../../../../../src/shared/adapters/inbound/http/validation/invalid-request.error.js';
import { QueueDecisionKind } from '../../../../../../../src/shared/adapters/inbound/messaging/queue-message-handler.js';
import { TemporarilyUnavailableError } from '../../../../../../../src/shared/application/errors/temporarily-unavailable.error.js';
import { canonicalJsonOf } from '../../../../../../../src/shared/domain/serialization/canonical-json.js';
import {
  RecordingTelemetry,
  RecordingLogContext,
} from '../../../../../../support/recording-telemetry.js';

const data = {
  providerId: 'provider-a',
  externalTransactionId: 'transaction-123',
  idempotencyKey: 'provider-a:transaction-123',
  playerId: 'player-1',
  walletId: '0192f291-27dd-7d3f-8071-5f8685deef37',
  roundId: 'round-987',
  gameId: 'fortune-chimp',
  kind: 'BET',
  money: { amount: '25.00', currency: 'BRL' },
};

function envelope(overrides: Record<string, unknown> = {}) {
  return {
    messageId: 'msg-123',
    type: 'WagerTransactionRequested',
    occurredAt: '2026-07-29T15:00:00.000Z',
    data,
    ...overrides,
  };
}

function received(body: unknown, receiveCount = 1) {
  return {
    queueMessageId: 'queue-message-1',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    receiveCount,
  };
}

let submitted: SubmitWagerTransactionCommand[];
let recorded: SubmitWagerTransactionCommand[];
let submitFailure: unknown;
let recordFailureError: unknown;
let warnings: string[];
let telemetry: RecordingTelemetry;
let logContext: RecordingLogContext;
let errors: string[];

function consumer(maximumReceiveCount = 5, retryBaseDelaySeconds = 1) {
  const submit = {
    execute: (command: SubmitWagerTransactionCommand) => {
      submitted.push(command);

      return submitFailure === undefined
        ? Promise.resolve({})
        : Promise.reject(submitFailure);
    },
  } as unknown as SubmitWagerTransactionUseCase;
  const recordFailure = {
    execute: (command: SubmitWagerTransactionCommand) => {
      recorded.push(command);

      return recordFailureError === undefined
        ? Promise.resolve('RECORDED')
        : Promise.reject(recordFailureError);
    },
  } as unknown as RecordWagerTransactionFailureUseCase;
  const logger: LoggerService = {
    log: () => undefined,
    warn: (message: unknown) => {
      warnings.push(JSON.stringify(message));
    },
    error: (message: unknown) => {
      errors.push(JSON.stringify(message));
    },
  };

  return new WagerTransactionConsumer(
    submit,
    recordFailure,
    { maximumReceiveCount, retryBaseDelaySeconds },
    logger,
    telemetry,
    logContext,
  );
}

class CodedError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

beforeEach(() => {
  submitted = [];
  recorded = [];
  submitFailure = undefined;
  recordFailureError = undefined;
  warnings = [];
  errors = [];
  telemetry = new RecordingTelemetry();
  logContext = new RecordingLogContext();
});

describe('parseWagerTransactionRequested', () => {
  it('reads the message of the challenge', () => {
    expect(parseWagerTransactionRequested(JSON.stringify(envelope()))).toEqual(
      envelope() as never,
    );
  });

  it('accepts a reference', () => {
    const message = parseWagerTransactionRequested(
      JSON.stringify(
        envelope({
          data: {
            ...data,
            kind: 'REFUND',
            referenceExternalTransactionId: 'transaction-100',
          },
        }),
      ),
    );

    expect(message.data.referenceExternalTransactionId).toBe('transaction-100');
  });

  it.each([
    ['text that is not json', 'not json'],
    [
      'another type of message',
      JSON.stringify(envelope({ type: 'SomethingElse' })),
    ],
    ['a message without id', JSON.stringify(envelope({ messageId: '' }))],
    [
      'a date that is not iso',
      JSON.stringify(envelope({ occurredAt: 'yesterday' })),
    ],
    [
      'data without the idempotency key',
      JSON.stringify(
        envelope({ data: { ...data, idempotencyKey: undefined } }),
      ),
    ],
    [
      'a blank idempotency key',
      JSON.stringify(envelope({ data: { ...data, idempotencyKey: '  ' } })),
    ],
    [
      'an opening',
      JSON.stringify(envelope({ data: { ...data, kind: 'OPENING' } })),
    ],
    [
      'a numeric amount',
      JSON.stringify(
        envelope({ data: { ...data, money: { amount: 25, currency: 'BRL' } } }),
      ),
    ],
    [
      'an unknown field in the data',
      JSON.stringify(envelope({ data: { ...data, bonus: true } })),
    ],
    [
      'an unknown field in the envelope',
      JSON.stringify(envelope({ extra: true })),
    ],
    ['a list', '[]'],
    ['null', 'null'],
  ])('refuses %s', (_description, body) => {
    let error: unknown;

    try {
      parseWagerTransactionRequested(body);
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect((error as InvalidRequestError).code).toBe('INVALID_MESSAGE');
  });
});

describe('WagerTransactionConsumer', () => {
  describe('a valid message', () => {
    it('submits it with the delivery and acknowledges it', async () => {
      const decision = await consumer().handle(received(envelope()));

      expect(decision).toEqual({ kind: QueueDecisionKind.Acknowledge });

      const [command] = submitted;

      expect(command?.idempotencyKey).toBe('provider-a:transaction-123');
      expect(command?.money.toJSON()).toEqual({
        amount: '25.00',
        currency: 'BRL',
      });
      expect(command?.authenticatedProviderId).toBeUndefined();
      expect(command?.correlationId).toBe('msg-123');
      expect(command?.causationId).toBe('msg-123');
      expect(command?.delivery?.consumerName).toBe(
        wagerTransactionsConsumerName,
      );
      expect(command?.delivery?.messageId).toBe('msg-123');
    });

    it('gives the same inbox hash to the same message written another way', async () => {
      const reordered = Object.fromEntries(
        Object.entries({
          ...envelope(),
          data: { ...data, money: { currency: 'BRL', amount: '25' } },
        }).reverse(),
      );

      await consumer().handle(received(envelope()));
      await consumer().handle(received(`  ${JSON.stringify(reordered)}  `));

      expect(submitted[0]?.delivery?.payloadHash).toBe(
        submitted[1]?.delivery?.payloadHash,
      );
      expect(submitted[0]?.delivery?.payloadHash).toBe(
        createHash('sha256').update(canonicalJsonOf(envelope())).digest('hex'),
      );
    });

    it('gives another inbox hash when the content changes', async () => {
      await consumer().handle(received(envelope()));
      await consumer().handle(
        received(envelope({ occurredAt: '2026-07-29T15:00:01.000Z' })),
      );

      expect(submitted[0]?.delivery?.payloadHash).not.toBe(
        submitted[1]?.delivery?.payloadHash,
      );
    });
  });

  describe('a message that can never be processed', () => {
    it.each([
      ['text that is not json', 'not json', 'INVALID_MESSAGE'],
      [
        'an invalid amount',
        envelope({
          data: { ...data, money: { amount: '1.001', currency: 'BRL' } },
        }),
        'INVALID_AMOUNT',
      ],
      [
        'an invalid currency',
        envelope({
          data: { ...data, money: { amount: '1.00', currency: 'real' } },
        }),
        'INVALID_CURRENCY',
      ],
    ])(
      'sends %s to the dead letter queue without submitting',
      async (_description, body, reason) => {
        const decision = await consumer().handle(received(body));

        expect(decision).toEqual({
          kind: QueueDecisionKind.DeadLetter,
          reason,
        });
        expect(submitted).toHaveLength(0);
        expect(warnings).toHaveLength(1);
      },
    );

    it.each([...permanentFailureCodes])(
      'sends a message that fails with %s to the dead letter queue on the first try',
      async (code) => {
        submitFailure = new CodedError(code);

        const decision = await consumer().handle(received(envelope(), 1));

        expect(decision).toEqual({
          kind: QueueDecisionKind.DeadLetter,
          reason: code,
        });
        expect(recorded).toHaveLength(0);
      },
    );

    it('sends a message id that came back with another content to the dead letter queue', async () => {
      submitFailure = new InboxMessageConflictError('consumer', 'msg-123');

      expect(await consumer().handle(received(envelope()))).toEqual({
        kind: QueueDecisionKind.DeadLetter,
        reason: 'INBOX_MESSAGE_CONFLICT',
      });
    });
  });

  describe('a temporary failure', () => {
    it.each([
      [
        'a temporarily unavailable database',
        new TemporarilyUnavailableError('database', new Error('down')),
        'TEMPORARILY_UNAVAILABLE',
      ],
      [
        'a concurrent wallet update',
        new CodedError('CONCURRENT_WALLET_UPDATE'),
        'CONCURRENT_WALLET_UPDATE',
      ],
      ['an unexpected error', new Error('bug'), 'UNEXPECTED_ERROR'],
    ])('retries %s with backoff', async (_description, failure, reason) => {
      submitFailure = failure;

      const decision = await consumer().handle(received(envelope(), 2));

      expect(decision).toEqual({
        kind: QueueDecisionKind.Retry,
        delaySeconds: 2,
        reason,
      });
      expect(recorded).toHaveLength(0);
      expect(warnings).toHaveLength(1);
    });

    it('doubles the delay at each attempt up to the maximum', () => {
      const delays = [1, 2, 3, 4, 5, 20].map((count) =>
        consumer(100, 1).retryDelaySecondsFor(count),
      );

      expect(delays).toEqual([1, 2, 4, 8, 16, maximumRetryDelaySeconds]);
    });

    it('retries right away when the base delay is zero', () => {
      expect(consumer(5, 0).retryDelaySecondsFor(3)).toBe(0);
    });

    it('records the failure and gives up on the last attempt', async () => {
      submitFailure = new TemporarilyUnavailableError(
        'database',
        new Error('down'),
      );

      const decision = await consumer(5).handle(received(envelope(), 5));

      expect(decision).toEqual({
        kind: QueueDecisionKind.DeadLetter,
        reason: 'TEMPORARILY_UNAVAILABLE',
      });
      expect(recorded).toHaveLength(1);
      expect(recorded[0]?.delivery?.messageId).toBe('msg-123');
    });

    it('gives up with the processing failure code when the error has no code', async () => {
      submitFailure = new Error('bug');

      expect(await consumer(3).handle(received(envelope(), 4))).toEqual({
        kind: QueueDecisionKind.DeadLetter,
        reason: 'PROCESSING_FAILED',
      });
    });

    it('still gives up when the failure cannot be recorded', async () => {
      submitFailure = new Error('bug');
      recordFailureError = new TemporarilyUnavailableError(
        'database',
        new Error('down'),
      );

      const decision = await consumer(1).handle(received(envelope(), 1));

      expect(decision.kind).toBe(QueueDecisionKind.DeadLetter);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain('TEMPORARILY_UNAVAILABLE');
    });

    it('still gives up when recording fails with an error without code', async () => {
      submitFailure = new Error('bug');
      recordFailureError = new Error('another bug');

      await consumer(1).handle(received(envelope(), 1));

      expect(errors[0]).toContain('UNEXPECTED_ERROR');
    });
  });

  describe('telemetry and log context', () => {
    it('processes a message inside a log context with its message, provider and wallet', async () => {
      await consumer().handle(received(envelope()));

      expect(logContext.opened).toEqual([
        {
          messageId: 'msg-123',
          correlationId: 'msg-123',
          providerId: data.providerId,
          walletId: data.walletId,
        },
      ]);
    });

    it('counts a retry from the queue', async () => {
      submitFailure = new TemporarilyUnavailableError(
        'database',
        new Error('down'),
      );

      await consumer(5).handle(received(envelope(), 1));

      expect(telemetry.retries).toEqual([{ source: 'queue', count: 1 }]);
      expect(telemetry.deadLetters).toEqual([]);
    });

    it('counts a dead letter with its reason, for a broken message and for the last attempt', async () => {
      await consumer().handle(received('not json'));

      submitFailure = new TemporarilyUnavailableError(
        'database',
        new Error('down'),
      );

      await consumer(1).handle(received(envelope(), 1));

      expect(telemetry.deadLetters).toEqual([
        'INVALID_MESSAGE',
        'TEMPORARILY_UNAVAILABLE',
      ]);
      expect(telemetry.retries).toEqual([]);
    });

    it('logs the retry and the dead letter with the queue message id and the reason as fields', async () => {
      submitFailure = new TemporarilyUnavailableError(
        'database',
        new Error('down'),
      );

      await consumer(5).handle(received(envelope(), 2));
      await consumer().handle(received('not json'));

      expect(warnings.map((warning) => JSON.parse(warning) as unknown)).toEqual(
        [
          {
            message: 'Queue message failed and will be retried',
            queueMessageId: 'queue-message-1',
            reason: 'TEMPORARILY_UNAVAILABLE',
            count: 2,
          },
          {
            message: 'Queue message moved to the dead letter queue',
            queueMessageId: 'queue-message-1',
            reason: 'INVALID_MESSAGE',
          },
        ],
      );
    });
  });
});
