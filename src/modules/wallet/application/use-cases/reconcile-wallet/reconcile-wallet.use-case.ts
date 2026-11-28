import { WalletReconciliation } from '../../../domain/value-objects/wallet-reconciliation.js';
import { WalletNotFoundError } from '../../errors/wallet-not-found.error.js';
import type { ReconciliationRecorderPort } from '../../ports/reconciliation-recorder.port.js';
import type { WalletReaderPort } from '../../ports/wallet-reader.port.js';

export class ReconcileWalletUseCase {
  constructor(
    private readonly wallets: WalletReaderPort,
    private readonly recorder: ReconciliationRecorderPort,
  ) {}

  async execute(walletId: string): Promise<WalletReconciliation> {
    const totals = await this.wallets.reconciliationTotalsOf(walletId);

    if (totals === undefined) {
      throw new WalletNotFoundError(walletId);
    }

    const reconciliation = WalletReconciliation.of({ walletId, ...totals });

    this.recorder.record(reconciliation);

    return reconciliation;
  }
}
