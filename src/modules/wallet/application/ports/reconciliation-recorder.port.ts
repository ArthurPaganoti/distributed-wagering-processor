import type { WalletReconciliation } from '../../domain/value-objects/wallet-reconciliation.js';

export abstract class ReconciliationRecorderPort {
  abstract record(reconciliation: WalletReconciliation): void;
}
