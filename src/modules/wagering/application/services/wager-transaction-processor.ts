import {
  type EventOrigin,
  eventContextFactory,
} from '../../../../integration/application/event-context-factory.js';
import type {
  EventContext,
  IntegrationEvent,
} from '../../../../integration/contracts/integration-event.js';
import { OutboxMessage } from '../../../../integration/domain/outbox/outbox-message.js';
import type { ClockPort } from '../../../../shared/application/ports/clock.port.js';
import type { IdentifierGeneratorPort } from '../../../../shared/application/ports/identifier-generator.port.js';
import type { WalletLedgerEntry } from '../../../wallet/domain/entities/wallet-ledger-entry.js';
import type { Wallet } from '../../../wallet/domain/entities/wallet.js';
import { InsufficientFundsError } from '../../../wallet/domain/errors/insufficient-funds.error.js';
import { WalletBalanceChanged } from '../../../wallet/domain/events/wallet-balance-changed.event.js';
import { LedgerDirection } from '../../../wallet/domain/value-objects/ledger-direction.js';
import type { WagerTransaction } from '../../domain/entities/wager-transaction.js';
import { WagerTransactionPendingReference } from '../../domain/events/wager-transaction-pending-reference.event.js';
import { WagerTransactionProcessed } from '../../domain/events/wager-transaction-processed.event.js';
import { WagerTransactionRejected } from '../../domain/events/wager-transaction-rejected.event.js';
import { ReferenceOutcome } from '../../domain/services/reference-evaluation.js';
import { RejectionCode } from '../../domain/value-objects/failure-code.js';
import { WagerTransactionStatus } from '../../domain/value-objects/wager-transaction-status.js';
import type { WageringRepositories } from '../ports/wagering-unit-of-work.port.js';

export class WagerTransactionProcessor {
  constructor(
    private readonly clock: ClockPort,
    private readonly identifiers: IdentifierGeneratorPort,
  ) {}

  async process(
    transaction: WagerTransaction,
    wallet: Wallet,
    repositories: WageringRepositories,
    origin: EventOrigin,
  ): Promise<void> {
    const statusBefore = transaction.status;
    const processedAt = this.clock.now();
    const entry = await this.decide(
      transaction,
      wallet,
      repositories,
      processedAt,
    );

    const hasChanged = transaction.status !== statusBefore;

    if (!hasChanged) {
      return;
    }

    if (entry !== undefined) {
      await repositories.wallets.recordMovement(wallet, entry);
    }

    await repositories.wagerTransactions.update(transaction);

    const nextEventContext = eventContextFactory(
      this.identifiers,
      origin,
      processedAt,
    );
    const events = this.eventsFor(transaction, wallet, entry, nextEventContext);
    const outboxMessages = events.map((event) => OutboxMessage.enqueue(event));

    await repositories.outbox.add(outboxMessages);

    if (transaction.isTerminal()) {
      await repositories.wagerTransactions.makeWaitingReferencesDue(
        transaction,
      );
    }
  }

  private async decide(
    transaction: WagerTransaction,
    wallet: Wallet,
    repositories: WageringRepositories,
    processedAt: Date,
  ): Promise<WalletLedgerEntry | undefined> {
    if (!wallet.isOwnedBy(transaction.playerId)) {
      transaction.reject(RejectionCode.WalletOwnerMismatch);

      return undefined;
    }

    if (transaction.money.currency !== wallet.currency) {
      transaction.reject(RejectionCode.CurrencyMismatch);

      return undefined;
    }

    const referenceExternalTransactionId =
      transaction.referenceExternalTransactionId;

    if (referenceExternalTransactionId === undefined) {
      return this.apply(transaction, wallet, undefined, processedAt);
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
        return this.applyWithReference(
          transaction,
          wallet,
          reference,
          repositories,
          processedAt,
        );
    }
  }

  private async applyWithReference(
    transaction: WagerTransaction,
    wallet: Wallet,
    reference: WagerTransaction,
    repositories: WageringRepositories,
    processedAt: Date,
  ): Promise<WalletLedgerEntry | undefined> {
    const isAlreadyReversed =
      transaction.isReversal() &&
      (await repositories.wagerTransactions.hasProcessedReversal(reference.id));

    if (isAlreadyReversed) {
      transaction.reject(RejectionCode.AlreadyReversed, wallet.balance);

      return undefined;
    }

    return this.apply(transaction, wallet, reference, processedAt);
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
    processedAt: Date,
  ): WalletLedgerEntry | undefined {
    const referenceTransactionId = reference?.id;

    if (!transaction.affectsBalance()) {
      transaction.markProcessed({
        referenceTransactionId,
        observedBalance: wallet.balance,
        processedAt,
      });

      return undefined;
    }

    const entry = this.moveBalance(transaction, wallet, reference, processedAt);

    if (entry === undefined) {
      return undefined;
    }

    transaction.markProcessed({
      referenceTransactionId,
      observedBalance: entry.balanceAfter,
      processedAt,
    });

    return entry;
  }

  private moveBalance(
    transaction: WagerTransaction,
    wallet: Wallet,
    reference: WagerTransaction | undefined,
    processedAt: Date,
  ): WalletLedgerEntry | undefined {
    const movement = {
      ledgerEntryId: this.identifiers.generate(),
      transactionId: transaction.id,
      occurredAt: processedAt,
    };
    const direction = transaction.ledgerDirectionFor(reference);

    try {
      if (direction === LedgerDirection.Debit) {
        return wallet.debit(transaction.money, movement);
      }

      return wallet.credit(transaction.money, movement);
    } catch (error) {
      if (!(error instanceof InsufficientFundsError)) {
        throw error;
      }

      const rejectionCode = transaction.isReversal()
        ? RejectionCode.ReversalWouldOverdraw
        : RejectionCode.InsufficientFunds;

      transaction.reject(rejectionCode, wallet.balance);

      return undefined;
    }
  }

  private eventsFor(
    transaction: WagerTransaction,
    wallet: Wallet,
    entry: WalletLedgerEntry | undefined,
    nextEventContext: () => EventContext,
  ): IntegrationEvent<unknown>[] {
    switch (transaction.status) {
      case WagerTransactionStatus.Processed: {
        const processed = WagerTransactionProcessed.from(
          transaction,
          nextEventContext(),
        );

        if (entry === undefined) {
          return [processed];
        }

        return [
          processed,
          WalletBalanceChanged.from(wallet, entry, nextEventContext()),
        ];
      }

      case WagerTransactionStatus.Rejected:
        return [WagerTransactionRejected.from(transaction, nextEventContext())];

      case WagerTransactionStatus.PendingReference:
      default:
        return [
          WagerTransactionPendingReference.from(
            transaction,
            nextEventContext(),
          ),
        ];
    }
  }
}
