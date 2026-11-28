import type { LoggerService } from '@nestjs/common';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'bun:test';
import { Registry } from 'prom-client';
import { MikroOrmWalletReader } from '../../../infrastructure/database/readers/mikro-orm-wallet.reader.js';
import {
  divergencesMetricName,
  PrometheusReconciliationRecorder,
} from '../../../infrastructure/observability/prometheus-reconciliation-recorder.js';
import { WagerTransactionKind } from '../../../src/modules/wagering/domain/value-objects/wager-transaction-kind.js';
import { WalletNotFoundError } from '../../../src/modules/wallet/application/errors/wallet-not-found.error.js';
import { ReconcileWalletUseCase } from '../../../src/modules/wallet/application/use-cases/reconcile-wallet/reconcile-wallet.use-case.js';
import type { WalletReconciliation } from '../../../src/modules/wallet/domain/value-objects/wallet-reconciliation.js';
import { rejectionOf } from '../../support/rejection.js';
import {
  brl,
  WageringTestApplication,
} from '../../support/wagering-test-application.js';

const concurrentBets = 60;
const minimumObservedStates = 2;

let application: WageringTestApplication;
let registry: Registry;
let warnings: string[];
let reconcile: ReconcileWalletUseCase;

beforeAll(async () => {
  application = await WageringTestApplication.start();
});

afterAll(async () => {
  await application.stop();
});

beforeEach(() => {
  registry = new Registry();
  warnings = [];

  const logger: LoggerService = {
    log: () => undefined,
    error: () => undefined,
    warn: (message: unknown) => {
      warnings.push(String(message));
    },
  };

  reconcile = new ReconcileWalletUseCase(
    new MikroOrmWalletReader(application.objectRelationalMapper),
    new PrometheusReconciliationRecorder(registry, logger),
  );
});

async function divergenceCount(): Promise<number | undefined> {
  const metric = await registry.getSingleMetric(divergencesMetricName)?.get();

  return metric?.values[0]?.value;
}

async function storeBalanceBehindTheLedger(
  walletId: string,
  balance: string,
): Promise<void> {
  await application.inspector.query(
    `DO $$ BEGIN
       SET LOCAL session_replication_role = replica;
       UPDATE wallets SET balance = ${balance} WHERE id = '${walletId}';
     END $$`,
  );
}

describe('Wallet reconciliation against PostgreSQL', () => {
  it('rebuilds the balance from every entry of the ledger', async () => {
    const wallet = await application.openWalletWith('100.00');

    for (const [kind, amount] of [
      [WagerTransactionKind.Bet, '30.00'],
      [WagerTransactionKind.Bet, '10.00'],
    ] as const) {
      await application.submitWagerTransaction.execute(
        application.command(wallet, { kind, money: brl(amount) }),
      );
    }

    const result = await reconcile.execute(wallet.id);

    expect(result.storedBalance.equals(brl('60.00'))).toBe(true);
    expect(result.calculatedBalance.equals(brl('60.00'))).toBe(true);
    expect(result.difference.equals(brl('0.00'))).toBe(true);
    expect(result.checkedEntries).toBe(3);
    expect(result.isConsistent()).toBe(true);
    expect(warnings).toEqual([]);
    expect(await divergenceCount()).toBe(0);
  });

  it('reconciles a wallet opened with zero and no entries', async () => {
    const wallet = await application.openWalletWith('0.00');

    const result = await reconcile.execute(wallet.id);

    expect(result.checkedEntries).toBe(0);
    expect(result.calculatedBalance.equals(brl('0.00'))).toBe(true);
    expect(result.isConsistent()).toBe(true);
  });

  it.each([
    ['above', '130.00', '30.00 BRL'],
    ['below', '70.00', '-30.00 BRL'],
  ])(
    'reports a stored balance %s the ledger, logs it, counts it and fixes nothing',
    async (_side, storedBalance, difference) => {
      const wallet = await application.openWalletWith('100.00');

      await storeBalanceBehindTheLedger(wallet.id, storedBalance);

      const result = await reconcile.execute(wallet.id);
      const summary = await application.inspector.ledgerSummary(wallet.id);

      expect(result.isConsistent()).toBe(false);
      expect(result.difference.toString()).toBe(difference);
      expect(result.calculatedBalance.equals(brl('100.00'))).toBe(true);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(wallet.id);
      expect(await divergenceCount()).toBe(1);
      expect(summary.balance).toBe(storedBalance);
      expect(summary.entries).toBe(1);

      await storeBalanceBehindTheLedger(wallet.id, '100.00');
    },
  );

  it('refuses a wallet that does not exist', async () => {
    const error = await rejectionOf(reconcile.execute(crypto.randomUUID()));

    expect(error).toBeInstanceOf(WalletNotFoundError);
  });

  it('never reports a false divergence while bets are being applied to the same wallet', async () => {
    const wallet = await application.openWalletWith('1000.00');
    let betsFinished = false;

    const bets = Promise.all(
      Array.from({ length: concurrentBets }, () =>
        application.submitWagerTransaction.execute(
          application.command(wallet, { money: brl('1.00') }),
        ),
      ),
    ).finally(() => {
      betsFinished = true;
    });
    const results: WalletReconciliation[] = [];

    while (!betsFinished) {
      results.push(await reconcile.execute(wallet.id));
    }

    await bets;

    const final = await reconcile.execute(wallet.id);
    const observedEntryCounts = new Set(
      results.map((result) => result.checkedEntries),
    );

    expect(observedEntryCounts.size).toBeGreaterThan(minimumObservedStates);
    expect(results.filter((result) => !result.isConsistent())).toEqual([]);
    expect(final.storedBalance.equals(brl('940.00'))).toBe(true);
    expect(final.checkedEntries).toBe(concurrentBets + 1);
    expect(final.isConsistent()).toBe(true);
    expect(await divergenceCount()).toBe(0);
  });
});
