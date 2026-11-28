import type { WalletReconciliation } from '../../domain/wallet-reconciliation.js';

export abstract class ReconciliationRecorderPort {
  abstract record(reconciliation: WalletReconciliation): void;
}
