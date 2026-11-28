import { SQL } from 'bun';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'bun:test';
import { MikroOrmPendingReferenceStore } from '../../../infrastructure/database/repositories/mikro-orm-pending-reference-store.js';
import { SystemClock } from '../../../infrastructure/system/system-clock.js';
import { TimeOrderedIdentifierGenerator } from '../../../infrastructure/system/time-ordered-identifier-generator.js';
import {
  type ClaimedPendingReference,
  type PendingReferenceClaim,
  PendingReferenceStorePort,
} from '../../../src/modules/wagering/application/ports/pending-reference-store.port.js';
import { WagerTransactionProcessor } from '../../../src/modules/wagering/application/services/wager-transaction-processor.js';
import { RetryPendingReferencesUseCase } from '../../../src/modules/wagering/application/use-cases/retry-pending-references/retry-pending-references.use-case.js';
import { RejectionCode } from '../../../src/modules/wagering/domain/value-objects/failure-code.js';
import { WagerTransactionKind } from '../../../src/modules/wagering/domain/value-objects/wager-transaction-kind.js';
import { WagerTransactionStatus } from '../../../src/modules/wagering/domain/value-objects/wager-transaction-status.js';
import type { Wallet } from '../../../src/modules/wallet/domain/entities/wallet.js';
import { maximumAmount } from '../../../src/shared/domain/money/money-limits.js';
import { RecordingTelemetry } from '../../support/recording-telemetry.js';
import { testEnvironment } from '../../support/test-environment.js';
import {
  brl,
  WageringTestApplication,
} from '../../support/wagering-test-application.js';

const longLeaseMilliseconds = 60_000;
const shortLeaseMilliseconds = 300;
const lockFreeSubmissionMilliseconds = 2_000;

let application: WageringTestApplication;
let store: MikroOrmPendingReferenceStore;

beforeAll(async () => {
  application = await WageringTestApplication.start();
  store = new MikroOrmPendingReferenceStore(application.objectRelationalMapper);
});

afterAll(async () => {
  await application.stop();
});

beforeEach(async () => {
  await application.inspector.query(
    "UPDATE wager_transactions SET status = 'REJECTED', failure_code = 'REFERENCE_NOT_FOUND', next_reference_attempt_at = NULL WHERE status = 'PENDING_REFERENCE'",
  );
});

class FixedClaims extends PendingReferenceStorePort {
  constructor(private readonly claims: ClaimedPendingReference[]) {
    super();
  }

  claimDue(): Promise<ClaimedPendingReference[]> {
    return Promise.resolve(this.claims);
  }
}

function retry(
  options: {
    maximumAttempts?: number;
    leaseMilliseconds?: number;
    claims?: PendingReferenceStorePort;
  } = {},
): RetryPendingReferencesUseCase {
  const clock = new SystemClock();
  const identifiers = new TimeOrderedIdentifierGenerator();

  return new RetryPendingReferencesUseCase(
    options.claims ?? store,
    application.unitOfWork,
    new WagerTransactionProcessor(clock, identifiers),
    clock,
    identifiers,
    {
      batchSize: 10,
      leaseMilliseconds: options.leaseMilliseconds ?? longLeaseMilliseconds,
      policy: {
        maximumAttempts: options.maximumAttempts ?? 5,
        backoff: { initialDelay: 1_000, maximumDelay: 60_000 },
      },
    },
    new RecordingTelemetry(),
  );
}

async function submit(
  wallet: Wallet,
  kind: WagerTransactionKind,
  externalTransactionId: string,
  referenceExternalTransactionId?: string,
) {
  return application.submitWagerTransaction.execute(
    application.command(wallet, {
      kind,
      externalTransactionId,
      referenceExternalTransactionId,
    }),
  );
}

async function waitingRefund(wallet: Wallet, betId: string) {
  const refund = await submit(
    wallet,
    WagerTransactionKind.Refund,
    `refund-${crypto.randomUUID()}`,
    betId,
  );

  expect(refund.status).toBe(WagerTransactionStatus.PendingReference);

  return refund;
}

async function statusOf(transactionId: string) {
  const row = await application.inspector.transaction(transactionId);

  return {
    status: row?.['status'],
    failureCode: row?.['failure_code'],
    referenceAttempts: row?.['reference_attempts'],
    nextReferenceAttemptAt: row?.['next_reference_attempt_at'],
  };
}

function totalOf(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function claimOf(
  transactionId: string,
  wallet: Wallet,
): PendingReferenceClaim & ClaimedPendingReference {
  const now = new Date();

  return {
    transactionId,
    walletId: wallet.id,
    dueAt: now,
    leaseUntil: new Date(now.getTime() + longLeaseMilliseconds),
    limit: 10,
  };
}

describe('Pending reference retry against PostgreSQL', () => {
  describe('claiming', () => {
    it('claims the due pending references with their wallet and leases them', async () => {
      const wallet = await application.openWalletWith('100.00');
      const refund = await waitingRefund(wallet, `bet-${crypto.randomUUID()}`);
      const leaseUntil = new Date(Date.now() + longLeaseMilliseconds);

      const claimed = await store.claimDue({
        dueAt: new Date(),
        leaseUntil,
        limit: 10,
      });

      expect(claimed).toEqual([
        { transactionId: refund.transactionId, walletId: wallet.id },
      ]);
      expect(
        (await statusOf(refund.transactionId)).nextReferenceAttemptAt,
      ).toEqual(leaseUntil);
    });

    it('does not hand a leased pending reference to anyone else until the lease expires', async () => {
      const wallet = await application.openWalletWith('100.00');
      const refund = await waitingRefund(wallet, `bet-${crypto.randomUUID()}`);

      await store.claimDue({
        dueAt: new Date(),
        leaseUntil: new Date(Date.now() + shortLeaseMilliseconds),
        limit: 10,
      });

      const whileLeased = await store.claimDue({
        dueAt: new Date(),
        leaseUntil: new Date(Date.now() + longLeaseMilliseconds),
        limit: 10,
      });

      await Bun.sleep(shortLeaseMilliseconds + 50);

      const afterTheLease = await store.claimDue({
        dueAt: new Date(),
        leaseUntil: new Date(Date.now() + longLeaseMilliseconds),
        limit: 10,
      });

      expect(whileLeased).toEqual([]);
      expect(afterTheLease.map((claim) => claim.transactionId)).toEqual([
        refund.transactionId,
      ]);
    });

    it('gives two simultaneous claims different pending references', async () => {
      const wallet = await application.openWalletWith('100.00');
      const refunds = await Promise.all(
        Array.from({ length: 8 }, () =>
          waitingRefund(wallet, `bet-${crypto.randomUUID()}`),
        ),
      );
      const claim = {
        dueAt: new Date(),
        leaseUntil: new Date(Date.now() + longLeaseMilliseconds),
        limit: 10,
      };

      const [first, second] = await Promise.all([
        store.claimDue(claim),
        store.claimDue(claim),
      ]);

      const firstIds = new Set(first.map((entry) => entry.transactionId));

      expect(
        second.filter((entry) => firstIds.has(entry.transactionId)),
      ).toEqual([]);
      expect(first.length + second.length).toBe(refunds.length);
    });

    it('respects the limit and leaves out what is not due or not waiting', async () => {
      const wallet = await application.openWalletWith('100.00');
      const notDue = await waitingRefund(wallet, `bet-${crypto.randomUUID()}`);

      await application.inspector.query(
        "UPDATE wager_transactions SET next_reference_attempt_at = now() + interval '1 hour' WHERE id = $1::uuid",
        [notDue.transactionId],
      );
      await submit(
        wallet,
        WagerTransactionKind.Bet,
        `bet-${crypto.randomUUID()}`,
      );

      const first = await waitingRefund(wallet, `bet-${crypto.randomUUID()}`);

      await waitingRefund(wallet, `bet-${crypto.randomUUID()}`);

      const claimed = await store.claimDue({
        dueAt: new Date(),
        leaseUntil: new Date(Date.now() + longLeaseMilliseconds),
        limit: 1,
      });

      expect(claimed.map((entry) => entry.transactionId)).toEqual([
        first.transactionId,
      ]);
    });
  });

  describe('waking', () => {
    async function scheduleInAnHour(transactionId: string): Promise<void> {
      await application.inspector.query(
        "UPDATE wager_transactions SET next_reference_attempt_at = now() + interval '1 hour' WHERE id = $1::uuid",
        [transactionId],
      );
    }

    it('applies a pending reference right away when its bet arrives, instead of waiting for the schedule', async () => {
      const wallet = await application.openWalletWith('100.00');
      const betId = `bet-${crypto.randomUUID()}`;
      const refund = await waitingRefund(wallet, betId);

      await scheduleInAnHour(refund.transactionId);

      const beforeTheBet = await retry().execute();

      await submit(wallet, WagerTransactionKind.Bet, betId);

      const afterTheBet = await retry().execute();

      expect(beforeTheBet.claimed).toBe(0);
      expect(afterTheBet).toMatchObject({ claimed: 1, processed: 1 });
      expect((await statusOf(refund.transactionId)).status).toBe(
        WagerTransactionStatus.Processed,
      );
    });

    it('wakes only the pending references of the same provider that wait for that transaction', async () => {
      const wallet = await application.openWalletWith('100.00');
      const betId = `bet-${crypto.randomUUID()}`;
      const waitingForIt = await waitingRefund(wallet, betId);
      const waitingForAnother = await waitingRefund(
        wallet,
        `bet-${crypto.randomUUID()}`,
      );
      const otherProvider = await application.submitWagerTransaction.execute(
        application.command(wallet, {
          providerId: 'provider-b',
          kind: WagerTransactionKind.Refund,
          referenceExternalTransactionId: betId,
        }),
      );

      for (const pending of [waitingForIt, waitingForAnother, otherProvider]) {
        await scheduleInAnHour(pending.transactionId);
      }

      await submit(wallet, WagerTransactionKind.Bet, betId);

      expect(
        (await statusOf(waitingForIt.transactionId)).nextReferenceAttemptAt,
      ).toBeNull();
      expect(
        (await statusOf(waitingForAnother.transactionId))
          .nextReferenceAttemptAt,
      ).not.toBeNull();
      expect(
        (await statusOf(otherProvider.transactionId)).nextReferenceAttemptAt,
      ).not.toBeNull();
    });

    it('skips without waiting a pending reference that someone else holds', async () => {
      const wallet = await application.openWalletWith('100.00');
      const betId = `bet-${crypto.randomUUID()}`;
      const refund = await waitingRefund(wallet, betId);

      await scheduleInAnHour(refund.transactionId);

      const holder = new SQL({
        hostname: testEnvironment.POSTGRES_HOST,
        port: Number(testEnvironment.POSTGRES_PORT),
        username: testEnvironment.POSTGRES_USER,
        password: testEnvironment.POSTGRES_PASSWORD,
        database: testEnvironment.POSTGRES_DB,
      });

      try {
        await holder.begin(async (transaction) => {
          await transaction.unsafe(
            'SELECT id FROM wager_transactions WHERE id = $1::uuid FOR UPDATE',
            [refund.transactionId],
          );

          const startedAt = Date.now();
          const bet = await submit(wallet, WagerTransactionKind.Bet, betId);

          expect(bet.status).toBe(WagerTransactionStatus.Processed);
          expect(Date.now() - startedAt).toBeLessThan(
            lockFreeSubmissionMilliseconds,
          );
        });
      } finally {
        await holder.close();
      }

      expect(
        (await statusOf(refund.transactionId)).nextReferenceAttemptAt,
      ).not.toBeNull();
    });
  });

  describe('retrying', () => {
    it('applies a refund that arrived before its bet and records both movements', async () => {
      const wallet = await application.openWalletWith('100.00');
      const betId = `bet-${crypto.randomUUID()}`;
      const refund = await waitingRefund(wallet, betId);

      await submit(wallet, WagerTransactionKind.Bet, betId);

      const result = await retry().execute();
      const summary = await application.inspector.ledgerSummary(wallet.id);

      expect(result).toMatchObject({ claimed: 1, processed: 1, failed: 0 });
      expect(await statusOf(refund.transactionId)).toMatchObject({
        status: WagerTransactionStatus.Processed,
        nextReferenceAttemptAt: null,
      });
      expect(summary).toMatchObject({
        balance: '100.00',
        ledgerBalance: '100.00',
        debits: 1,
        credits: 2,
      });
      expect(
        await application.inspector.outboxEventTypes(refund.transactionId),
      ).toEqual([
        'WagerTransactionPendingReference',
        'WagerTransactionProcessed',
      ]);
    });

    it('counts an attempt while the reference is missing and rejects once they run out', async () => {
      const wallet = await application.openWalletWith('100.00');
      const refund = await waitingRefund(wallet, `bet-${crypto.randomUUID()}`);
      const retryWithTwoAttempts = (claims: PendingReferenceStorePort) =>
        retry({ maximumAttempts: 2, claims });

      const first = await retryWithTwoAttempts(store).execute();
      const afterFirst = await statusOf(refund.transactionId);
      const second = await retryWithTwoAttempts(
        new FixedClaims([claimOf(refund.transactionId, wallet)]),
      ).execute();

      expect(first).toMatchObject({ claimed: 1, stillWaiting: 1 });
      expect(afterFirst.referenceAttempts).toBe(1);
      expect(afterFirst.status).toBe(WagerTransactionStatus.PendingReference);
      expect(
        new Date(String(afterFirst.nextReferenceAttemptAt)).getTime(),
      ).toBeGreaterThan(Date.now());
      expect(second).toMatchObject({ claimed: 1, rejected: 1 });
      expect(await statusOf(refund.transactionId)).toMatchObject({
        status: WagerTransactionStatus.Rejected,
        failureCode: RejectionCode.ReferenceNotFound,
        referenceAttempts: 2,
        nextReferenceAttemptAt: null,
      });
      expect(
        await application.inspector.outboxEventTypes(refund.transactionId),
      ).toEqual([
        'WagerTransactionPendingReference',
        'WagerTransactionRejected',
      ]);
      expect(
        (await application.inspector.ledgerSummary(wallet.id)).balance,
      ).toBe('100.00');
    });

    it('applies a pending reference once when two workers retry it at the same time', async () => {
      const wallet = await application.openWalletWith('100.00');
      const betId = `bet-${crypto.randomUUID()}`;
      const refund = await waitingRefund(wallet, betId);

      await submit(wallet, WagerTransactionKind.Bet, betId);

      const sameClaim = new FixedClaims([
        claimOf(refund.transactionId, wallet),
      ]);
      const results = await Promise.all([
        retry({ claims: sameClaim }).execute(),
        retry({ claims: sameClaim }).execute(),
      ]);

      expect(totalOf(results.map((result) => result.processed))).toBe(1);
      expect(totalOf(results.map((result) => result.alreadyFinished))).toBe(1);
      expect(
        await application.inspector.ledgerSummary(wallet.id),
      ).toMatchObject({
        balance: '100.00',
        ledgerBalance: '100.00',
        credits: 2,
      });
    });

    it('lets only one of a refund and a rollback of the same bet reverse it when both are retried together', async () => {
      const wallet = await application.openWalletWith('100.00');
      const betId = `bet-${crypto.randomUUID()}`;
      const refund = await waitingRefund(wallet, betId);
      const rollback = await submit(
        wallet,
        WagerTransactionKind.Rollback,
        `rollback-${crypto.randomUUID()}`,
        betId,
      );

      await submit(wallet, WagerTransactionKind.Bet, betId);

      await Promise.all([
        retry({
          claims: new FixedClaims([claimOf(refund.transactionId, wallet)]),
        }).execute(),
        retry({
          claims: new FixedClaims([claimOf(rollback.transactionId, wallet)]),
        }).execute(),
      ]);

      const outcomes = [
        await statusOf(refund.transactionId),
        await statusOf(rollback.transactionId),
      ];

      expect(
        outcomes
          .map((outcome) => String(outcome.status))
          .sort((left, right) => left.localeCompare(right)),
      ).toEqual([
        WagerTransactionStatus.Processed,
        WagerTransactionStatus.Rejected,
      ]);
      expect(outcomes.map((outcome) => outcome.failureCode)).toContain(
        RejectionCode.AlreadyReversed,
      );
      expect(
        await application.inspector.ledgerSummary(wallet.id),
      ).toMatchObject({
        balance: '100.00',
        ledgerBalance: '100.00',
        debits: 1,
        credits: 2,
      });
    });

    it('lets another worker take over after the first one dies holding the claim', async () => {
      const wallet = await application.openWalletWith('100.00');
      const betId = `bet-${crypto.randomUUID()}`;
      const refund = await waitingRefund(wallet, betId);

      await submit(wallet, WagerTransactionKind.Bet, betId);
      await store.claimDue({
        dueAt: new Date(),
        leaseUntil: new Date(Date.now() + shortLeaseMilliseconds),
        limit: 10,
      });

      const beforeTheLeaseExpires = await retry().execute();

      await Bun.sleep(shortLeaseMilliseconds + 50);

      const afterTheLeaseExpires = await retry().execute();

      expect(beforeTheLeaseExpires.claimed).toBe(0);
      expect(afterTheLeaseExpires).toMatchObject({ claimed: 1, processed: 1 });
      expect((await statusOf(refund.transactionId)).status).toBe(
        WagerTransactionStatus.Processed,
      );
    });

    it('stays consistent when the bet arrives while the pending reference is being retried', async () => {
      const wallet = await application.openWalletWith('100.00');
      const betId = `bet-${crypto.randomUUID()}`;
      const refund = await waitingRefund(wallet, betId);

      await Promise.all([
        submit(wallet, WagerTransactionKind.Bet, betId),
        retry({
          claims: new FixedClaims([claimOf(refund.transactionId, wallet)]),
        }).execute(),
      ]);
      await retry({
        claims: new FixedClaims([claimOf(refund.transactionId, wallet)]),
      }).execute();

      expect((await statusOf(refund.transactionId)).status).toBe(
        WagerTransactionStatus.Processed,
      );
      expect(
        await application.inspector.ledgerSummary(wallet.id),
      ).toMatchObject({
        balance: '100.00',
        ledgerBalance: '100.00',
        debits: 1,
        credits: 2,
      });
    });

    it('rejects with AMOUNT_OUT_OF_RANGE when applying the reference would pass the largest balance', async () => {
      const wallet = await application.openWalletWith(maximumAmount);
      const betId = `bet-${crypto.randomUUID()}`;
      const win = await application.submitWagerTransaction.execute(
        application.command(wallet, {
          kind: WagerTransactionKind.Win,
          externalTransactionId: `win-${crypto.randomUUID()}`,
          referenceExternalTransactionId: betId,
          money: brl('10.00'),
        }),
      );

      await application.submitWagerTransaction.execute(
        application.command(wallet, {
          kind: WagerTransactionKind.Bet,
          externalTransactionId: betId,
          money: brl('1.00'),
        }),
      );

      const result = await retry().execute();

      expect(result).toMatchObject({ claimed: 1, rejected: 1, failed: 0 });
      expect(await statusOf(win.transactionId)).toMatchObject({
        status: WagerTransactionStatus.Rejected,
        failureCode: RejectionCode.AmountOutOfRange,
        nextReferenceAttemptAt: null,
      });
      expect(
        await application.inspector.outboxEventTypes(win.transactionId),
      ).toEqual([
        'WagerTransactionPendingReference',
        'WagerTransactionRejected',
      ]);
      expect(
        await application.inspector.ledgerSummary(wallet.id),
      ).toMatchObject({
        balance: '999999999999999998.99',
        ledgerBalance: '999999999999999998.99',
        credits: 1,
        debits: 1,
      });
    });

    it('rejects by the reference rules when the bet arrives with another amount', async () => {
      const wallet = await application.openWalletWith('100.00');
      const betId = `bet-${crypto.randomUUID()}`;
      const refund = await waitingRefund(wallet, betId);

      await application.submitWagerTransaction.execute(
        application.command(wallet, {
          kind: WagerTransactionKind.Bet,
          externalTransactionId: betId,
          money: brl('30.00'),
        }),
      );

      const result = await retry().execute();

      expect(result).toMatchObject({ claimed: 1, rejected: 1 });
      expect(await statusOf(refund.transactionId)).toMatchObject({
        status: WagerTransactionStatus.Rejected,
        failureCode: RejectionCode.AmountMismatch,
      });
      expect(
        (await application.inspector.ledgerSummary(wallet.id)).balance,
      ).toBe('70.00');
    });
  });
});
