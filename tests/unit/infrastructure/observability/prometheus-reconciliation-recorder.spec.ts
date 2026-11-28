import type { LoggerService } from '@nestjs/common';
import { beforeEach, describe, expect, it } from 'bun:test';
import { Registry } from 'prom-client';
import {
  divergencesMetricName,
  PrometheusReconciliationRecorder,
  reconciliationsMetricName,
} from '../../../../infrastructure/observability/prometheus-reconciliation-recorder.js';
import { WalletReconciliation } from '../../../../src/modules/wallet/domain/value-objects/wallet-reconciliation.js';
import { Money } from '../../../../src/shared/domain/money/money.js';

function brl(amount: string): Money {
  return Money.from({ amount, currency: 'BRL' });
}

function reconciliation(stored: string, calculated: string) {
  return WalletReconciliation.of({
    walletId: 'wallet-1',
    storedBalance: brl(stored),
    calculatedBalance: brl(calculated),
    checkedEntries: 4,
  });
}

let registry: Registry;
let warnings: string[];
let recorder: PrometheusReconciliationRecorder;

async function valueOf(
  metricName: string,
  labels: Record<string, string> = {},
): Promise<number | undefined> {
  const metric = await registry.getSingleMetric(metricName)?.get();

  return metric?.values.find((value) =>
    Object.entries(labels).every(
      ([label, expected]) => value.labels[label] === expected,
    ),
  )?.value;
}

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

  recorder = new PrometheusReconciliationRecorder(registry, logger);
});

describe('PrometheusReconciliationRecorder', () => {
  it('counts a consistent reconciliation and logs nothing', async () => {
    recorder.record(reconciliation('75.00', '75.00'));

    expect(
      await valueOf(reconciliationsMetricName, { result: 'consistent' }),
    ).toBe(1);
    expect(await valueOf(divergencesMetricName)).toBe(0);
    expect(warnings).toEqual([]);
  });

  it('counts a divergence in both metrics and logs the wallet and the amounts', async () => {
    recorder.record(reconciliation('90.00', '100.00'));
    recorder.record(reconciliation('110.00', '100.00'));

    expect(
      await valueOf(reconciliationsMetricName, { result: 'divergent' }),
    ).toBe(2);
    expect(await valueOf(divergencesMetricName)).toBe(2);
    expect(warnings).toEqual([
      'Wallet wallet-1 diverges from its ledger: stored 90.00 BRL, calculated 100.00 BRL, difference -10.00 BRL, over 4 entries',
      'Wallet wallet-1 diverges from its ledger: stored 110.00 BRL, calculated 100.00 BRL, difference 10.00 BRL, over 4 entries',
    ]);
  });

  it('registers its metrics in the registry it receives', () => {
    expect(registry.getSingleMetric(reconciliationsMetricName)).toBeDefined();
    expect(registry.getSingleMetric(divergencesMetricName)).toBeDefined();
  });
});
