import {
  ForeignKeyConstraintViolationException,
  UniqueConstraintViolationException,
} from '@mikro-orm/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { IntegrationEvent } from '../../../../src/integration/contracts/integration-event.js';
import { OutboxMessage } from '../../../../src/integration/domain/outbox/outbox-message.js';
import { ExternalTransactionConflictError } from '../../../../src/modules/wagering/application/errors/external-transaction-conflict.error.js';
import type { WageringRepositories } from '../../../../src/modules/wagering/application/ports/wagering-unit-of-work.port.js';
import {
  type CreateWagerTransactionProps,
  WagerTransaction,
} from '../../../../src/modules/wagering/domain/entities/wager-transaction.js';
import { RejectionCode } from '../../../../src/modules/wagering/domain/value-objects/failure-code.js';
import { WagerTransactionKind } from '../../../../src/modules/wagering/domain/value-objects/wager-transaction-kind.js';
import { WagerTransactionStatus } from '../../../../src/modules/wagering/domain/value-objects/wager-transaction-status.js';
import { ConcurrentWalletUpdateError } from '../../../../src/modules/wallet/application/errors/concurrent-wallet-update.error.js';
import { WalletAlreadyExistsError } from '../../../../src/modules/wallet/application/errors/wallet-already-exists.error.js';
import { Wallet } from '../../../../src/modules/wallet/domain/entities/wallet.js';
import { rejectionOf } from '../../../support/rejection.js';
import {
  brl,
  WageringTestApplication,
} from '../../../support/wagering-test-application.js';

let application: WageringTestApplication;

beforeAll(async () => {
  application = await WageringTestApplication.start();
});

afterAll(async () => {
  await application.stop();
});

const now = new Date('2026-11-28T12:00:00.000Z');

function run<Result>(
  work: (repositories: WageringRepositories) => Promise<Result>,
): Promise<Result> {
  return application.unitOfWork.run(work);
}

async function emptyWallet(playerId = `player-${crypto.randomUUID()}`) {
  const { wallet } = Wallet.open({
    id: crypto.randomUUID(),
    playerId,
    initialBalance: brl('0.00'),
    openedAt: now,
  });

  await run((repositories) => repositories.wallets.add(wallet));

  return wallet;
}

function transactionProps(
  wallet: Wallet,
  overrides: Partial<CreateWagerTransactionProps> = {},
): CreateWagerTransactionProps {
  const externalTransactionId = `external-${crypto.randomUUID()}`;

  return {
    id: crypto.randomUUID(),
    providerId: 'provider-a',
    externalTransactionId,
    idempotencyKey: `provider-a:${externalTransactionId}`,
    payloadHash: 'b'.repeat(64),
    walletId: wallet.id,
    playerId: wallet.playerId,
    roundId: 'round-1',
    gameId: 'game-1',
    kind: WagerTransactionKind.Loss,
    money: brl('0.00'),
    referenceExternalTransactionId: undefined,
    createdAt: now,
    ...overrides,
  };
}

class SomethingHappened extends IntegrationEvent<{ readonly value: string }> {
  readonly eventType = 'SomethingHappened';
  readonly version = 1;

  static about(aggregateId: string): SomethingHappened {
    return new SomethingHappened({
      eventId: crypto.randomUUID(),
      aggregateId,
      correlationId: 'correlation-1',
      occurredAt: now,
      data: { value: 'value-1' },
    });
  }
}

describe('MikroORM repositories', () => {
  describe('wallets', () => {
    it('stores a wallet and reads it back with an exact balance', async () => {
      const wallet = await application.openWalletWith('1234.56');

      const found = await run((repositories) =>
        repositories.wallets.findForUpdate(wallet.id),
      );

      expect(found?.id).toBe(wallet.id);
      expect(found?.playerId).toBe(wallet.playerId);
      expect(found?.currency).toBe('BRL');
      expect(found?.balance.equals(brl('1234.56'))).toBe(true);
      expect(found?.version).toBe(1);
      expect(found?.createdAt).toEqual(wallet.createdAt);
      expect(found?.updatedAt).toEqual(wallet.updatedAt);
    });

    it('finds nothing for a wallet that does not exist', async () => {
      const found = await run((repositories) =>
        repositories.wallets.findForUpdate(crypto.randomUUID()),
      );

      expect(found).toBeUndefined();
    });

    it('refuses a second wallet for the same player and currency', async () => {
      const wallet = await emptyWallet();

      const error = await rejectionOf(emptyWallet(wallet.playerId));

      expect(error).toBeInstanceOf(WalletAlreadyExistsError);
    });

    it('lets any other database error through', async () => {
      const wallet = await emptyWallet();

      const error = await rejectionOf(
        run((repositories) => repositories.wallets.add(wallet)),
      );

      expect(error).toBeInstanceOf(UniqueConstraintViolationException);
      expect(error).not.toBeInstanceOf(WalletAlreadyExistsError);
    });

    it('records a movement together with its ledger entry', async () => {
      const wallet = await application.openWalletWith('100.00');
      const bet = WagerTransaction.create(
        transactionProps(wallet, {
          kind: WagerTransactionKind.Bet,
          money: brl('40.00'),
        }),
      );

      await run(async (repositories) => {
        const locked = await repositories.wallets.findForUpdate(wallet.id);

        if (locked === undefined) {
          throw new Error('missing wallet');
        }

        await repositories.wagerTransactions.add(bet);

        const entry = locked.debit(bet.money, {
          ledgerEntryId: crypto.randomUUID(),
          transactionId: bet.id,
          occurredAt: now,
        });

        bet.markProcessed({
          referenceTransactionId: undefined,
          observedBalance: entry.balanceAfter,
          processedAt: now,
        });
        await repositories.wallets.recordMovement(locked, entry);
        await repositories.wagerTransactions.update(bet);
      });

      const summary = await application.inspector.ledgerSummary(wallet.id);

      expect(summary.balance).toBe('60.00');
      expect(summary.version).toBe(2);
      expect(summary.ledgerBalance).toBe('60.00');
    });

    it('refuses a movement computed from a version that is no longer current', async () => {
      const wallet = await application.openWalletWith('100.00');
      const stale = Wallet.rehydrate({
        id: wallet.id,
        playerId: wallet.playerId,
        currency: wallet.currency,
        balance: brl('100.00'),
        version: 1,
        createdAt: wallet.createdAt,
        updatedAt: wallet.updatedAt,
      });

      await application.submitWagerTransaction.execute(
        application.command(wallet, { money: brl('10.00') }),
      );

      const entry = stale.debit(brl('10.00'), {
        ledgerEntryId: crypto.randomUUID(),
        transactionId: crypto.randomUUID(),
        occurredAt: now,
      });

      const error = await rejectionOf(
        run((repositories) =>
          repositories.wallets.recordMovement(stale, entry),
        ),
      );

      expect(error).toBeInstanceOf(ConcurrentWalletUpdateError);
      expect(
        (await application.inspector.ledgerSummary(wallet.id)).balance,
      ).toBe('90.00');
    });

    it('makes a second reader wait until the lock of the first is released', async () => {
      const wallet = await emptyWallet();
      const events: string[] = [];
      let releaseFirst: () => void = () => undefined;
      let firstLocked: () => void = () => undefined;
      const firstHasLock = new Promise<void>((resolve) => {
        firstLocked = resolve;
      });

      const first = run(async (repositories) => {
        await repositories.wallets.findForUpdate(wallet.id);
        events.push('first locked');
        firstLocked();
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
        events.push('first released');
      });

      await firstHasLock;

      const second = run(async (repositories) => {
        await repositories.wallets.findForUpdate(wallet.id);
        events.push('second locked');
      });

      await Bun.sleep(200);
      events.push('waited');
      releaseFirst();
      await Promise.all([first, second]);

      expect(events).toEqual([
        'first locked',
        'waited',
        'first released',
        'second locked',
      ]);
    });

    it('does not make a reader of another wallet wait', async () => {
      const lockedWallet = await emptyWallet();
      const otherWallet = await emptyWallet();
      let releaseFirst: () => void = () => undefined;
      let firstLocked: () => void = () => undefined;
      const firstHasLock = new Promise<void>((resolve) => {
        firstLocked = resolve;
      });

      const first = run(async (repositories) => {
        await repositories.wallets.findForUpdate(lockedWallet.id);
        firstLocked();
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      });

      await firstHasLock;

      const other = await run((repositories) =>
        repositories.wallets.findForUpdate(otherWallet.id),
      );

      releaseFirst();
      await first;

      expect(other?.id).toBe(otherWallet.id);
    });
  });

  describe('wager transactions', () => {
    it('claims a key once and reports the second claim as taken', async () => {
      const wallet = await emptyWallet();
      const props = transactionProps(wallet);

      const first = await run((repositories) =>
        repositories.wagerTransactions.claim(WagerTransaction.create(props)),
      );
      const second = await run((repositories) =>
        repositories.wagerTransactions.claim(
          WagerTransaction.create({ ...props, id: crypto.randomUUID() }),
        ),
      );

      expect(first).toBe(true);
      expect(second).toBe(false);
      expect(
        await application.inspector.transactionsOf(wallet.id),
      ).toHaveLength(1);
    });

    it('refuses the same external transaction under another key when claiming', async () => {
      const wallet = await emptyWallet();
      const props = transactionProps(wallet);

      await run((repositories) =>
        repositories.wagerTransactions.claim(WagerTransaction.create(props)),
      );

      const error = await rejectionOf(
        run((repositories) =>
          repositories.wagerTransactions.claim(
            WagerTransaction.create({
              ...props,
              id: crypto.randomUUID(),
              idempotencyKey: 'another-key',
            }),
          ),
        ),
      );

      expect(error).toBeInstanceOf(ExternalTransactionConflictError);
    });

    it('refuses the same external transaction under another key when adding', async () => {
      const wallet = await emptyWallet();
      const props = transactionProps(wallet);

      await run((repositories) =>
        repositories.wagerTransactions.add(WagerTransaction.create(props)),
      );

      const error = await rejectionOf(
        run((repositories) =>
          repositories.wagerTransactions.add(
            WagerTransaction.create({
              ...props,
              id: crypto.randomUUID(),
              idempotencyKey: 'another-key',
            }),
          ),
        ),
      );

      expect(error).toBeInstanceOf(ExternalTransactionConflictError);
    });

    it('lets any other database error through', async () => {
      const wallet = await emptyWallet();

      const error = await rejectionOf(
        run((repositories) =>
          repositories.wagerTransactions.claim(
            WagerTransaction.create(
              transactionProps(wallet, { walletId: crypto.randomUUID() }),
            ),
          ),
        ),
      );

      expect(error).toBeInstanceOf(ForeignKeyConstraintViolationException);
    });

    it('finds a transaction by its key and by its external id', async () => {
      const wallet = await emptyWallet();
      const transaction = WagerTransaction.create(transactionProps(wallet));

      await run((repositories) =>
        repositories.wagerTransactions.add(transaction),
      );

      const [byKey, byExternalId, missing] = await run((repositories) =>
        Promise.all([
          repositories.wagerTransactions.findByIdempotencyKey(
            'provider-a',
            transaction.idempotencyKey,
          ),
          repositories.wagerTransactions.findByExternalTransactionId(
            'provider-a',
            transaction.externalTransactionId,
          ),
          repositories.wagerTransactions.findByExternalTransactionId(
            'provider-b',
            transaction.externalTransactionId,
          ),
        ]),
      );

      expect(byKey?.id).toBe(transaction.id);
      expect(byKey?.payloadHash).toBe('b'.repeat(64));
      expect(byKey?.money.equals(brl('0.00'))).toBe(true);
      expect(byKey?.createdAt).toEqual(now);
      expect(byExternalId?.id).toBe(transaction.id);
      expect(missing).toBeUndefined();
    });

    it('updates the outcome of a transaction', async () => {
      const wallet = await emptyWallet();
      const transaction = WagerTransaction.create(transactionProps(wallet));

      await run((repositories) =>
        repositories.wagerTransactions.add(transaction),
      );
      transaction.reject(RejectionCode.WalletOwnerMismatch, brl('0.00'));

      await run((repositories) =>
        repositories.wagerTransactions.update(transaction),
      );

      const stored = await run((repositories) =>
        repositories.wagerTransactions.findByIdempotencyKey(
          'provider-a',
          transaction.idempotencyKey,
        ),
      );

      expect(stored?.status).toBe(WagerTransactionStatus.Rejected);
      expect(stored?.failureCode).toBe(RejectionCode.WalletOwnerMismatch);
      expect(stored?.observedBalance?.equals(brl('0.00'))).toBe(true);
    });

    it('finds a transaction by its id', async () => {
      const wallet = await emptyWallet();
      const transaction = WagerTransaction.create(transactionProps(wallet));

      await run((repositories) =>
        repositories.wagerTransactions.add(transaction),
      );

      const [found, missing] = await run((repositories) =>
        Promise.all([
          repositories.wagerTransactions.findById(transaction.id),
          repositories.wagerTransactions.findById(crypto.randomUUID()),
        ]),
      );

      expect(found?.externalTransactionId).toBe(
        transaction.externalTransactionId,
      );
      expect(missing).toBeUndefined();
    });

    it('stores the reference attempts and the next attempt of a waiting transaction', async () => {
      const wallet = await emptyWallet();
      const refund = WagerTransaction.create(
        transactionProps(wallet, {
          kind: WagerTransactionKind.Refund,
          money: brl('5.00'),
          referenceExternalTransactionId: 'missing-bet',
        }),
      );
      const attemptedAt = new Date('2026-11-28T12:00:10.000Z');

      refund.markPendingReference();
      await run((repositories) => repositories.wagerTransactions.add(refund));
      refund.recordMissingReference({
        attemptedAt,
        reference: undefined,
        observedBalance: brl('0.00'),
        policy: {
          maximumAttempts: 5,
          backoff: { initialDelay: 2_000, maximumDelay: 60_000 },
        },
      });
      await run((repositories) =>
        repositories.wagerTransactions.update(refund),
      );

      const stored = await run((repositories) =>
        repositories.wagerTransactions.findById(refund.id),
      );

      expect(stored?.status).toBe(WagerTransactionStatus.PendingReference);
      expect(stored?.referenceAttempts).toBe(1);
      expect(stored?.nextReferenceAttemptAt).toEqual(
        new Date('2026-11-28T12:00:12.000Z'),
      );
    });

    it('knows whether a reference was already reversed', async () => {
      const wallet = await application.openWalletWith('100.00');
      const bet = application.command(wallet);
      const betResult = await application.submitWagerTransaction.execute(bet);
      const otherBet = await application.submitWagerTransaction.execute(
        application.command(wallet),
      );

      await application.submitWagerTransaction.execute(
        application.command(wallet, {
          kind: WagerTransactionKind.Refund,
          referenceExternalTransactionId: bet.externalTransactionId,
        }),
      );

      const [reversed, notReversed] = await run((repositories) =>
        Promise.all([
          repositories.wagerTransactions.hasProcessedReversal(
            betResult.transactionId,
          ),
          repositories.wagerTransactions.hasProcessedReversal(
            otherBet.transactionId,
          ),
        ]),
      );

      expect(reversed).toBe(true);
      expect(notReversed).toBe(false);
    });
  });

  describe('outbox', () => {
    it('stores each message with its envelope', async () => {
      const wallet = await emptyWallet();
      const message = OutboxMessage.enqueue(SomethingHappened.about(wallet.id));

      await run((repositories) => repositories.outbox.add([message]));

      const stored = await application.inspector.outboxMessage(message.id);

      expect(stored?.['event_type']).toBe('SomethingHappened');
      expect(stored?.['aggregate_id']).toBe(wallet.id);
      expect(stored?.['attempts']).toBe(0);
      expect(stored?.['published_at']).toBeNull();
      expect(stored?.['payload']).toEqual(message.payload);
    });

    it('accepts an empty list without touching the table', async () => {
      const before = await application.inspector.countRows('outbox_messages');

      await run((repositories) => repositories.outbox.add([]));

      expect(await application.inspector.countRows('outbox_messages')).toBe(
        before,
      );
    });
  });

  describe('unit of work', () => {
    it('undoes every write when the work fails', async () => {
      const wallet = await emptyWallet();
      const transaction = WagerTransaction.create(transactionProps(wallet));
      const message = OutboxMessage.enqueue(SomethingHappened.about(wallet.id));

      const error = await rejectionOf(
        run(async (repositories) => {
          await repositories.wagerTransactions.add(transaction);
          await repositories.outbox.add([message]);
          throw new Error('the work failed');
        }),
      );

      expect((error as Error).message).toBe('the work failed');
      expect(await application.inspector.transaction(transaction.id)).toBe(
        undefined,
      );
      expect(await application.inspector.outboxMessage(message.id)).toBe(
        undefined,
      );
    });

    it('undoes every write when a deferred check fails at commit', async () => {
      const wallet = await application.openWalletWith('100.00');
      const bet = WagerTransaction.create(
        transactionProps(wallet, {
          kind: WagerTransactionKind.Bet,
          money: brl('10.00'),
        }),
      );

      bet.markProcessed({
        referenceTransactionId: undefined,
        observedBalance: brl('90.00'),
        processedAt: now,
      });

      const error = await rejectionOf(
        run((repositories) => repositories.wagerTransactions.add(bet)),
      );

      expect(String(error)).toContain('ledger entry does not match');
      expect(await application.inspector.transaction(bet.id)).toBe(undefined);
    });

    it('returns what the work returns', async () => {
      expect(await run(() => Promise.resolve('result'))).toBe('result');
    });
  });
});
