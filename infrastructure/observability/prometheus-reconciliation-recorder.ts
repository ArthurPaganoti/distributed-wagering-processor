import type { LoggerService } from '@nestjs/common';
import { Counter, type Registry } from 'prom-client';
import { ReconciliationRecorderPort } from '../../src/modules/wallet/application/ports/reconciliation-recorder.port.js';
import type { WalletReconciliation } from '../../src/modules/wallet/domain/value-objects/wallet-reconciliation.js';

export const reconciliationsMetricName = 'wallet_reconciliations_total';
export const divergencesMetricName = 'wallet_reconciliation_divergences_total';

const resultLabel = 'result';
const consistentResult = 'consistent';
const divergentResult = 'divergent';

export class PrometheusReconciliationRecorder extends ReconciliationRecorderPort {
  private readonly reconciliations: Counter;
  private readonly divergences: Counter;

  constructor(
    registry: Registry,
    private readonly logger: LoggerService,
  ) {
    super();

    this.reconciliations = new Counter({
      name: reconciliationsMetricName,
      help: 'Wallet reconciliations, by result',
      labelNames: [resultLabel],
      registers: [registry],
    });
    this.divergences = new Counter({
      name: divergencesMetricName,
      help: 'Wallet reconciliations whose stored balance differs from the ledger',
      registers: [registry],
    });
  }

  record(reconciliation: WalletReconciliation): void {
    if (reconciliation.isConsistent()) {
      this.reconciliations.inc({ [resultLabel]: consistentResult });

      return;
    }

    this.reconciliations.inc({ [resultLabel]: divergentResult });
    this.divergences.inc();
    this.logger.warn(
      `Wallet ${reconciliation.walletId} diverges from its ledger: stored ${reconciliation.storedBalance.toString()}, calculated ${reconciliation.calculatedBalance.toString()}, difference ${reconciliation.difference.toString()}, over ${String(reconciliation.checkedEntries)} entries`,
      PrometheusReconciliationRecorder.name,
    );
  }
}
