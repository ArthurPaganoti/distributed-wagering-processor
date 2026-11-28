import type { ClockPort } from '../../../../core/application/ports/clock.port.js';
import type { IdentifierGeneratorPort } from '../../../../core/application/ports/identifier-generator.port.js';
import type {
  EventContext,
  IntegrationEvent,
} from '../../../../core/domain/events/integration-event.js';
import { OutboxMessage } from '../../../../core/domain/outbox/outbox-message.js';
import { InsufficientFundsError } from '../../../wallet/domain/errors/insufficient-funds.error.js';
import { WalletBalanceChanged } from '../../../wallet/domain/events/wallet-balance-changed.event.js';
import { LedgerDirection } from '../../../wallet/domain/ledger-direction.js';
import type { Wallet } from '../../../wallet/domain/wallet.js';
import type { WalletLedgerEntry } from '../../../wallet/domain/wallet-ledger-entry.js';
import { WagerTransactionPendingReference } from '../../domain/events/wager-transaction-pending-reference.event.js';
import { WagerTransactionProcessed } from '../../domain/events/wager-transaction-processed.event.js';
import { WagerTransactionRejected } from '../../domain/events/wager-transaction-rejected.event.js';
import { RejectionCode } from '../../domain/failure-code.js';
import { ReferenceOutcome } from '../../domain/reference-evaluation.js';
import type { WagerTransaction } from '../../domain/wager-transaction.js';
import { WagerTransactionStatus } from '../../domain/wager-transaction-status.js';
import type { WageringRepositories } from '../ports/wagering-unit-of-work.port.js';

export interface ProcessingContext {
  readonly correlationId: string;
  readonly causationId: string | undefined;
}

export class WagerTransactionProcessor {
  constructor(
    private readonly clock: ClockPort,
    private readonly identifiers: IdentifierGeneratorPort,
  ) {}

  async process(
    transaction: WagerTransaction,
    wallet: Wallet,
    repositories: WageringRepositories,
    context: ProcessingContext,
  ): Promise<void> {
    const statusBefore = transaction.status;
    const entry = await this.decide(transaction, wallet, repositories);
    if (transaction.status === statusBefore) {
      return;
    }
    if (entry !== undefined) {
      await repositories.wallets.recordMovement(wallet, entry);
    }
    await repositories.wagerTransactions.update(transaction);
    await repositories.outbox.add(
      this.eventsFor(transaction, wallet, entry, context).map((event) =>
        OutboxMessage.enqueue(event),
      ),
    );
  }

  private async decide(
    transaction: WagerTransaction,
    wallet: Wallet,
    repositories: WageringRepositories,
  ): Promise<WalletLedgerEntry | undefined> {
    if (!wallet.isOwnedBy(transaction.playerId)) {
      transaction.reject(RejectionCode.WalletOwnerMismatch, wallet.balance);
      return undefined;
    }
    if (transaction.money.currency !== wallet.currency) {
      transaction.reject(RejectionCode.CurrencyMismatch, wallet.balance);
      return undefined;
    }
    const referenceExternalTransactionId =
      transaction.referenceExternalTransactionId;
    if (referenceExternalTransactionId === undefined) {
      return this.apply(transaction, wallet, undefined);
    }
    const reference =
      await repositories.wagerTransactions.findByExternalTransactionId(
        transaction.providerId,
        referenceExternalTransactionId,
      );
    if (reference === undefined) {
      this.waitForReference(transaction);
      return undefined;
    }
    const evaluation = transaction.evaluateReference(reference);
    switch (evaluation.outcome) {
      case ReferenceOutcome.Waiting:
        this.waitForReference(transaction);
        return undefined;
      case ReferenceOutcome.Rejected:
        transaction.reject(evaluation.rejectionCode, wallet.balance);
        return undefined;
      case ReferenceOutcome.Accepted:
        if (
          transaction.isReversal() &&
          (await repositories.wagerTransactions.hasProcessedReversal(
            reference.id,
          ))
        ) {
          transaction.reject(RejectionCode.AlreadyReversed, wallet.balance);
          return undefined;
        }
        return this.apply(transaction, wallet, reference);
    }
  }

  private waitForReference(transaction: WagerTransaction): void {
    if (transaction.status !== WagerTransactionStatus.PendingReference) {
      transaction.markPendingReference();
    }
  }

  private apply(
    transaction: WagerTransaction,
    wallet: Wallet,
    reference: WagerTransaction | undefined,
  ): WalletLedgerEntry | undefined {
    const processedAt = this.clock.now();
    const referenceTransactionId = reference?.id;
    if (!transaction.affectsBalance()) {
      transaction.markProcessed({
        referenceTransactionId,
        observedBalance: wallet.balance,
        processedAt,
      });
      return undefined;
    }
    const movement = {
      ledgerEntryId: this.identifiers.generate(),
      transactionId: transaction.id,
      occurredAt: processedAt,
    };
    let entry: WalletLedgerEntry;
    try {
      entry =
        transaction.ledgerDirectionFor(reference) === LedgerDirection.Debit
          ? wallet.debit(transaction.money, movement)
          : wallet.credit(transaction.money, movement);
    } catch (error) {
      if (!(error instanceof InsufficientFundsError)) {
        throw error;
      }
      transaction.reject(
        transaction.isReversal()
          ? RejectionCode.ReversalWouldOverdraw
          : RejectionCode.InsufficientFunds,
        wallet.balance,
      );
      return undefined;
    }
    transaction.markProcessed({
      referenceTransactionId,
      observedBalance: entry.balanceAfter,
      processedAt,
    });
    return entry;
  }

  private eventsFor(
    transaction: WagerTransaction,
    wallet: Wallet,
    entry: WalletLedgerEntry | undefined,
    context: ProcessingContext,
  ): IntegrationEvent<unknown>[] {
    const occurredAt = this.clock.now();
    const eventContext = (): EventContext => ({
      eventId: this.identifiers.generate(),
      correlationId: context.correlationId,
      causationId: context.causationId,
      occurredAt,
    });
    switch (transaction.status) {
      case WagerTransactionStatus.Processed:
        return [
          WagerTransactionProcessed.from(transaction, eventContext()),
          ...(entry === undefined
            ? []
            : [WalletBalanceChanged.from(wallet, entry, eventContext())]),
        ];
      case WagerTransactionStatus.Rejected:
        return [WagerTransactionRejected.from(transaction, eventContext())];
      default:
        return [
          WagerTransactionPendingReference.from(transaction, eventContext()),
        ];
    }
  }
}
