import { eventContextFactory } from '../../../../core/application/event-context-factory.js';
import type { ClockPort } from '../../../../core/application/ports/clock.port.js';
import type { IdentifierGeneratorPort } from '../../../../core/application/ports/identifier-generator.port.js';
import type { Money } from '../../../../core/domain/money/money.js';
import { OutboxMessage } from '../../../../core/domain/outbox/outbox-message.js';
import { WalletBalanceChanged } from '../../../wallet/domain/events/wallet-balance-changed.event.js';
import type { WalletLedgerEntry } from '../../../wallet/domain/wallet-ledger-entry.js';
import { Wallet } from '../../../wallet/domain/wallet.js';
import { WagerTransactionProcessed } from '../../domain/events/wager-transaction-processed.event.js';
import {
  describeOpeningPayload,
  WagerTransaction,
} from '../../domain/wager-transaction.js';
import { hashWagerTransactionPayload } from '../hash-wager-transaction-payload.js';
import type {
  WageringRepositories,
  WageringUnitOfWorkPort,
} from '../ports/wagering-unit-of-work.port.js';

export interface OpenWalletCommand {
  readonly playerId: string;
  readonly initialBalance: Money;
  readonly correlationId: string;
}

interface Opening {
  readonly wallet: Wallet;
  readonly entry: WalletLedgerEntry;
  readonly transactionId: string;
  readonly openedAt: Date;
  readonly correlationId: string;
}

export class OpenWalletUseCase {
  constructor(
    private readonly unitOfWork: WageringUnitOfWorkPort,
    private readonly clock: ClockPort,
    private readonly identifiers: IdentifierGeneratorPort,
  ) {}

  async execute(command: OpenWalletCommand): Promise<Wallet> {
    const walletId = this.identifiers.generate();
    const openingTransactionId = this.identifiers.generate();
    const openedAt = this.clock.now();

    const { wallet, openingEntry } = Wallet.open({
      id: walletId,
      playerId: command.playerId,
      initialBalance: command.initialBalance,
      openedAt,
      openingMovement: {
        ledgerEntryId: this.identifiers.generate(),
        transactionId: openingTransactionId,
      },
    });

    return this.unitOfWork.run(async (repositories) => {
      await repositories.wallets.add(wallet);

      if (openingEntry !== undefined) {
        await this.recordOpening(repositories, {
          wallet,
          entry: openingEntry,
          transactionId: openingTransactionId,
          openedAt,
          correlationId: command.correlationId,
        });
      }

      return wallet;
    });
  }

  private async recordOpening(
    repositories: WageringRepositories,
    opening: Opening,
  ): Promise<void> {
    const { wallet, entry, openedAt } = opening;
    const openingPayloadProps = {
      walletId: wallet.id,
      playerId: wallet.playerId,
      money: entry.money,
    };

    const transaction = WagerTransaction.createOpening({
      ...openingPayloadProps,
      id: opening.transactionId,
      payloadHash: hashWagerTransactionPayload(
        describeOpeningPayload(openingPayloadProps),
      ),
      createdAt: openedAt,
    });

    transaction.markProcessed({
      referenceTransactionId: undefined,
      observedBalance: entry.balanceAfter,
      processedAt: openedAt,
    });

    await repositories.wagerTransactions.add(transaction);
    await repositories.wallets.appendLedgerEntry(entry);

    const nextEventContext = eventContextFactory(
      this.identifiers,
      { correlationId: opening.correlationId, causationId: undefined },
      openedAt,
    );
    const outboxMessages = [
      WagerTransactionProcessed.from(transaction, nextEventContext()),
      WalletBalanceChanged.from(wallet, entry, nextEventContext()),
    ].map((event) => OutboxMessage.enqueue(event));

    await repositories.outbox.add(outboxMessages);
  }
}
