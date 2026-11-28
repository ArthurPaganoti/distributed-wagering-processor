import { toMoneyResponse } from '../../../../../../shared/adapters/inbound/http/money/money.response.js';
import type { WalletLedgerEntry } from '../../../../domain/entities/wallet-ledger-entry.js';
import type { Wallet } from '../../../../domain/entities/wallet.js';
import type { WalletReconciliation } from '../../../../domain/value-objects/wallet-reconciliation.js';
import type {
  LedgerEntryResponse,
  WalletReconciliationResponse,
  WalletResponse,
} from '../dto/wallet.responses.js';

export function toWalletResponse(wallet: Wallet): WalletResponse {
  return {
    id: wallet.id,
    playerId: wallet.playerId,
    balance: toMoneyResponse(wallet.balance),
    version: wallet.version,
  };
}

export function toLedgerEntryResponse(
  entry: WalletLedgerEntry,
): LedgerEntryResponse {
  return {
    id: entry.id,
    transactionId: entry.transactionId,
    direction: entry.direction,
    money: toMoneyResponse(entry.money),
    balanceBefore: toMoneyResponse(entry.balanceBefore),
    balanceAfter: toMoneyResponse(entry.balanceAfter),
    walletVersion: entry.walletVersion,
    createdAt: entry.createdAt.toISOString(),
  };
}

export function toWalletReconciliationResponse(
  reconciliation: WalletReconciliation,
): WalletReconciliationResponse {
  return {
    walletId: reconciliation.walletId,
    storedBalance: toMoneyResponse(reconciliation.storedBalance),
    calculatedBalance: toMoneyResponse(reconciliation.calculatedBalance),
    difference: toMoneyResponse(reconciliation.difference),
    consistent: reconciliation.isConsistent(),
    checkedEntries: reconciliation.checkedEntries,
  };
}
