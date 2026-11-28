import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { ExternalTransactionConflictError } from '../../../src/modules/wagering/application/errors/external-transaction-conflict.error.js';
import { IdempotencyKeyConflictError } from '../../../src/modules/wagering/application/errors/idempotency-key-conflict.error.js';
import type { SubmitWagerTransactionResult } from '../../../src/modules/wagering/application/use-cases/submit-wager-transaction/submit-wager-transaction.use-case.js';
import { RejectionCode } from '../../../src/modules/wagering/domain/value-objects/failure-code.js';
import { WagerTransactionKind } from '../../../src/modules/wagering/domain/value-objects/wager-transaction-kind.js';
import { WagerTransactionStatus } from '../../../src/modules/wagering/domain/value-objects/wager-transaction-status.js';
import { WalletNotFoundError } from '../../../src/modules/wallet/application/errors/wallet-not-found.error.js';
import type { Wallet } from '../../../src/modules/wallet/domain/entities/wallet.js';
import { Money } from '../../../src/shared/domain/money/money.js';
import { rejectionOf } from '../../support/rejection.js';
import {
  brl,
  WageringTestApplication,
} from '../../support/wagering-test-application.js';

let application: WageringTestApplication;

beforeAll(async () => {
  application = await WageringTestApplication.start();
});

afterAll(async () => {
  await application.stop();
});

async function expectLedgerToMatchBalance(wallet: Wallet): Promise<void> {
  const summary = await application.inspector.ledgerSummary(wallet.id);

  expect(summary.ledgerBalance).toBe(summary.balance);

  if (summary.entries > 0) {
    expect(summary.lastBalanceAfter).toBe(summary.balance);
  }
}

function statusesOf(results: readonly SubmitWagerTransactionResult[]) {
  return results.map((result) => result.status).sort();
}

describe('Submitting wager transactions against PostgreSQL', () => {
  describe('a bet', () => {
    it('commits the transaction, the balance, the ledger entry and the events together', async () => {
      const wallet = await application.openWalletWith('1000.00');

      const result = await application.submitWagerTransaction.execute(
        application.command(wallet),
      );

      expect(result.status).toBe(WagerTransactionStatus.Processed);
      expect(result.balance?.equals(brl('975.00'))).toBe(true);
      expect(result.idempotentReplay).toBe(false);

      const stored = await application.inspector.transaction(
        result.transactionId,
      );

      expect(stored?.['status']).toBe('PROCESSED');
      expect(stored?.['observed_balance']).toBe('975.00');

      const summary = await application.inspector.ledgerSummary(wallet.id);

      expect(summary.balance).toBe('975.00');
      expect(summary.version).toBe(2);
      expect(summary.debits).toBe(1);
      expect(
        await application.inspector.outboxEventTypes(result.transactionId),
      ).toEqual(['WagerTransactionProcessed']);
      expect(await application.inspector.outboxEventTypes(wallet.id)).toEqual([
        'WalletBalanceChanged',
        'WalletBalanceChanged',
      ]);
      await expectLedgerToMatchBalance(wallet);
    });

    it('is stored as rejected without touching the balance when funds are not enough', async () => {
      const wallet = await application.openWalletWith('10.00');

      const result = await application.submitWagerTransaction.execute(
        application.command(wallet, { money: brl('10.01') }),
      );

      expect(result.status).toBe(WagerTransactionStatus.Rejected);
      expect(result.failureCode).toBe(RejectionCode.InsufficientFunds);

      const stored = await application.inspector.transaction(
        result.transactionId,
      );

      expect(stored?.['failure_code']).toBe('INSUFFICIENT_FUNDS');
      expect(stored?.['observed_balance']).toBe('10.00');
      expect(
        await application.inspector.outboxEventTypes(result.transactionId),
      ).toEqual(['WagerTransactionRejected']);

      const summary = await application.inspector.ledgerSummary(wallet.id);

      expect(summary.balance).toBe('10.00');
      expect(summary.version).toBe(1);
      expect(summary.entries).toBe(1);
    });

    it('is stored as rejected when the player does not own the wallet', async () => {
      const wallet = await application.openWalletWith('100.00');

      const result = await application.submitWagerTransaction.execute(
        application.command(wallet, { playerId: 'someone-else' }),
      );

      expect(result.failureCode).toBe(RejectionCode.WalletOwnerMismatch);
      expect(result.balance).toBeUndefined();
      expect(
        (await application.inspector.ledgerSummary(wallet.id)).balance,
      ).toBe('100.00');
    });

    it('is stored as rejected when the currency differs from the wallet', async () => {
      const wallet = await application.openWalletWith('100.00');

      const result = await application.submitWagerTransaction.execute(
        application.command(wallet, {
          money: Money.from({ amount: '5.00', currency: 'USD' }),
        }),
      );

      expect(result.status).toBe(WagerTransactionStatus.Rejected);
      expect(result.failureCode).toBe(RejectionCode.CurrencyMismatch);
      expect(result.balance).toBeUndefined();
      expect(
        (await application.inspector.ledgerSummary(wallet.id)).balance,
      ).toBe('100.00');
    });

    it('refuses a wallet that does not exist and stores nothing', async () => {
      const wallet = await application.openWalletWith('1.00');
      const transactionsBefore =
        await application.inspector.countRows('wager_transactions');
      const outboxBefore =
        await application.inspector.countRows('outbox_messages');

      const error = await rejectionOf(
        application.submitWagerTransaction.execute(
          application.command(wallet, { walletId: crypto.randomUUID() }),
        ),
      );

      expect(error).toBeInstanceOf(WalletNotFoundError);
      expect(await application.inspector.countRows('wager_transactions')).toBe(
        transactionsBefore,
      );
      expect(await application.inspector.countRows('outbox_messages')).toBe(
        outboxBefore,
      );
    });
  });

  describe('a full round', () => {
    it('keeps the balance equal to the ledger after every kind of operation', async () => {
      const wallet = await application.openWalletWith('100.00');
      const submit = (
        overrides: Parameters<WageringTestApplication['command']>[1],
      ) =>
        application.submitWagerTransaction.execute(
          application.command(wallet, overrides),
        );

      const bet = await submit({ externalTransactionId: `bet-${wallet.id}` });
      const win = await submit({
        kind: WagerTransactionKind.Win,
        money: brl('60.00'),
        referenceExternalTransactionId: `bet-${wallet.id}`,
        externalTransactionId: `win-${wallet.id}`,
      });
      const rollbackOfWin = await submit({
        kind: WagerTransactionKind.Rollback,
        money: brl('60.00'),
        referenceExternalTransactionId: `win-${wallet.id}`,
      });
      const refund = await submit({
        kind: WagerTransactionKind.Refund,
        referenceExternalTransactionId: `bet-${wallet.id}`,
        externalTransactionId: `refund-${wallet.id}`,
      });
      const rollbackOfRefundedBet = await submit({
        kind: WagerTransactionKind.Rollback,
        referenceExternalTransactionId: `bet-${wallet.id}`,
      });
      const rollbackOfRefund = await submit({
        kind: WagerTransactionKind.Rollback,
        referenceExternalTransactionId: `refund-${wallet.id}`,
      });
      const loss = await submit({
        kind: WagerTransactionKind.Loss,
        money: brl('0.00'),
      });

      expect(bet.balance?.equals(brl('75.00'))).toBe(true);
      expect(win.balance?.equals(brl('135.00'))).toBe(true);
      expect(rollbackOfWin.balance?.equals(brl('75.00'))).toBe(true);
      expect(refund.balance?.equals(brl('100.00'))).toBe(true);
      expect(rollbackOfRefundedBet.failureCode).toBe(
        RejectionCode.AlreadyReversed,
      );
      expect(rollbackOfRefund.balance?.equals(brl('75.00'))).toBe(true);
      expect(loss.status).toBe(WagerTransactionStatus.Processed);
      expect(loss.balance?.equals(brl('75.00'))).toBe(true);

      const summary = await application.inspector.ledgerSummary(wallet.id);

      expect(summary.balance).toBe('75.00');
      expect(summary.version).toBe(6);
      expect(summary.entries).toBe(6);
      await expectLedgerToMatchBalance(wallet);
    });

    it('rejects a rollback that would overdraw the wallet with its own code', async () => {
      const wallet = await application.openWalletWith('0.00');

      await application.submitWagerTransaction.execute(
        application.command(wallet, {
          kind: WagerTransactionKind.Win,
          money: brl('50.00'),
          externalTransactionId: `win-${wallet.id}`,
        }),
      );
      await application.submitWagerTransaction.execute(
        application.command(wallet, { money: brl('50.00') }),
      );

      const rollback = await application.submitWagerTransaction.execute(
        application.command(wallet, {
          kind: WagerTransactionKind.Rollback,
          money: brl('50.00'),
          referenceExternalTransactionId: `win-${wallet.id}`,
        }),
      );

      expect(rollback.failureCode).toBe(RejectionCode.ReversalWouldOverdraw);
      expect(
        (await application.inspector.ledgerSummary(wallet.id)).balance,
      ).toBe('0.00');
    });

    it('keeps a refund that arrives before its bet waiting for the reference', async () => {
      const wallet = await application.openWalletWith('100.00');

      const refund = await application.submitWagerTransaction.execute(
        application.command(wallet, {
          kind: WagerTransactionKind.Refund,
          referenceExternalTransactionId: `late-bet-${wallet.id}`,
        }),
      );

      expect(refund.status).toBe(WagerTransactionStatus.PendingReference);
      expect(
        (await application.inspector.transaction(refund.transactionId))?.[
          'status'
        ],
      ).toBe('PENDING_REFERENCE');
      expect(
        await application.inspector.outboxEventTypes(refund.transactionId),
      ).toEqual(['WagerTransactionPendingReference']);
      expect(
        (await application.inspector.ledgerSummary(wallet.id)).entries,
      ).toBe(1);
    });
  });

  describe('idempotency', () => {
    it('answers a repeated request with the original outcome and no new effect', async () => {
      const wallet = await application.openWalletWith('100.00');
      const command = application.command(wallet);
      const original =
        await application.submitWagerTransaction.execute(command);

      await application.submitWagerTransaction.execute(
        application.command(wallet, {
          kind: WagerTransactionKind.Win,
          money: brl('10.00'),
        }),
      );

      const replay = await application.submitWagerTransaction.execute(command);

      expect(replay).toEqual({ ...original, idempotentReplay: true });
      expect(replay.balance?.equals(brl('75.00'))).toBe(true);

      const summary = await application.inspector.ledgerSummary(wallet.id);

      expect(summary.debits).toBe(1);
      expect(
        await application.inspector.outboxEventTypes(original.transactionId),
      ).toEqual(['WagerTransactionProcessed']);
    });

    it('refuses the same key with a different payload', async () => {
      const wallet = await application.openWalletWith('100.00');
      const command = application.command(wallet);

      await application.submitWagerTransaction.execute(command);

      const error = await rejectionOf(
        application.submitWagerTransaction.execute({
          ...command,
          money: brl('26.00'),
        }),
      );

      expect(error).toBeInstanceOf(IdempotencyKeyConflictError);
      expect(
        (await application.inspector.ledgerSummary(wallet.id)).balance,
      ).toBe('75.00');
    });

    it('refuses the same external transaction under another key and keeps nothing', async () => {
      const wallet = await application.openWalletWith('100.00');
      const command = application.command(wallet);

      await application.submitWagerTransaction.execute(command);

      const outboxBefore =
        await application.inspector.countRows('outbox_messages');

      const error = await rejectionOf(
        application.submitWagerTransaction.execute({
          ...command,
          idempotencyKey: `another-key-${wallet.id}`,
        }),
      );

      expect(error).toBeInstanceOf(ExternalTransactionConflictError);
      expect(
        await application.inspector.transactionsOf(wallet.id),
      ).toHaveLength(2);
      expect(await application.inspector.countRows('outbox_messages')).toBe(
        outboxBefore,
      );
    });

    it('scopes the key to the provider', async () => {
      const wallet = await application.openWalletWith('100.00');
      const command = application.command(wallet);

      await application.submitWagerTransaction.execute(command);

      const otherProvider = await application.submitWagerTransaction.execute({
        ...command,
        providerId: 'provider-b',
      });

      expect(otherProvider.idempotentReplay).toBe(false);
      expect(
        (await application.inspector.ledgerSummary(wallet.id)).balance,
      ).toBe('50.00');
    });
  });

  describe('concurrency', () => {
    it.each(Array.from({ length: 5 }, (_value, index) => index + 1))(
      'processes exactly one of two simultaneous bets of 80.00 on 100.00 (round %i)',
      async () => {
        const wallet = await application.openWalletWith('100.00');

        const results = await Promise.all([
          application.submitWagerTransaction.execute(
            application.command(wallet, { money: brl('80.00') }),
          ),
          application.submitWagerTransaction.execute(
            application.command(wallet, { money: brl('80.00') }),
          ),
        ]);

        expect(statusesOf(results)).toEqual([
          WagerTransactionStatus.Processed,
          WagerTransactionStatus.Rejected,
        ]);

        const rejected = results.find(
          (result) => result.status === WagerTransactionStatus.Rejected,
        );

        expect(rejected?.failureCode).toBe(RejectionCode.InsufficientFunds);

        const summary = await application.inspector.ledgerSummary(wallet.id);

        expect(summary.balance).toBe('20.00');
        expect(summary.debits).toBe(1);
        await expectLedgerToMatchBalance(wallet);
      },
    );

    it('debits once when the same bet arrives 50 times at the same moment', async () => {
      const wallet = await application.openWalletWith('100.00');
      const command = application.command(wallet);

      const results = await Promise.all(
        Array.from({ length: 50 }, () =>
          application.submitWagerTransaction.execute(command),
        ),
      );

      expect(new Set(results.map((result) => result.transactionId)).size).toBe(
        1,
      );
      expect(results.filter((result) => !result.idempotentReplay)).toHaveLength(
        1,
      );

      for (const result of results) {
        expect(result.status).toBe(WagerTransactionStatus.Processed);
        expect(result.balance?.equals(brl('75.00'))).toBe(true);
      }

      const summary = await application.inspector.ledgerSummary(wallet.id);

      expect(summary.balance).toBe('75.00');
      expect(summary.debits).toBe(1);
      expect(
        await application.inspector.transactionsOf(wallet.id),
      ).toHaveLength(2);
    });

    it('never overdraws when many bets compete for the same wallet', async () => {
      const wallet = await application.openWalletWith('100.00');

      const results = await Promise.all(
        Array.from({ length: 20 }, () =>
          application.submitWagerTransaction.execute(
            application.command(wallet, { money: brl('10.00') }),
          ),
        ),
      );

      const processed = results.filter(
        (result) => result.status === WagerTransactionStatus.Processed,
      );

      expect(processed).toHaveLength(10);
      expect(
        results.filter(
          (result) => result.failureCode === RejectionCode.InsufficientFunds,
        ),
      ).toHaveLength(10);
      expect(
        new Set(processed.map((result) => result.balance?.toString())),
      ).toEqual(
        new Set(
          Array.from({ length: 10 }, (_value, index) =>
            brl(`${String(index * 10)}.00`).toString(),
          ),
        ),
      );

      const summary = await application.inspector.ledgerSummary(wallet.id);

      expect(summary.balance).toBe('0.00');
      expect(summary.version).toBe(11);
      await expectLedgerToMatchBalance(wallet);
    });

    it('processes different wallets in parallel without mixing their balances', async () => {
      const wallets = await Promise.all(
        Array.from({ length: 8 }, () => application.openWalletWith('50.00')),
      );

      await Promise.all(
        wallets.flatMap((wallet) =>
          Array.from({ length: 4 }, () =>
            application.submitWagerTransaction.execute(
              application.command(wallet, { money: brl('5.00') }),
            ),
          ),
        ),
      );

      for (const wallet of wallets) {
        const summary = await application.inspector.ledgerSummary(wallet.id);

        expect(summary.balance).toBe('30.00');
        expect(summary.debits).toBe(4);
        await expectLedgerToMatchBalance(wallet);
      }
    });

    it('reverses a bet only once when two refunds arrive together', async () => {
      const wallet = await application.openWalletWith('100.00');
      const bet = application.command(wallet);

      await application.submitWagerTransaction.execute(bet);

      const results = await Promise.all(
        Array.from({ length: 2 }, () =>
          application.submitWagerTransaction.execute(
            application.command(wallet, {
              kind: WagerTransactionKind.Refund,
              referenceExternalTransactionId: bet.externalTransactionId,
            }),
          ),
        ),
      );

      expect(statusesOf(results)).toEqual([
        WagerTransactionStatus.Processed,
        WagerTransactionStatus.Rejected,
      ]);
      expect(
        results.find(
          (result) => result.status === WagerTransactionStatus.Rejected,
        )?.failureCode,
      ).toBe(RejectionCode.AlreadyReversed);

      const summary = await application.inspector.ledgerSummary(wallet.id);

      expect(summary.balance).toBe('100.00');
      expect(summary.credits).toBe(2);
    });
  });
});
