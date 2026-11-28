import type { ClockPort } from '../../../../core/application/ports/clock.port.js';
import type { IdentifierGeneratorPort } from '../../../../core/application/ports/identifier-generator.port.js';
import type { Money } from '../../../../core/domain/money/money.js';
import { OutboxMessage } from '../../../../core/domain/outbox/outbox-message.js';
import { WalletBalanceChanged } from '../../../wallet/domain/events/wallet-balance-changed.event.js';
import { Wallet } from '../../../wallet/domain/wallet.js';
import { WagerTransactionProcessed } from '../../domain/events/wager-transaction-processed.event.js';
import {
  describeOpeningPayload,
  WagerTransaction,
} from '../../domain/wager-transaction.js';
import { hashWagerTransactionPayload } from '../hash-wager-transaction-payload.js';
import type { WageringUnitOfWorkPort } from '../ports/wagering-unit-of-work.port.js';

export interface OpenWalletCommand {
  readonly playerId: string;
  readonly initialBalance: Money;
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
      if (openingEntry === undefined) {
        return wallet;
      }
      const openingProps = {
        walletId,
        playerId: command.playerId,
        money: command.initialBalance,
      };
      const opening = WagerTransaction.createOpening({
        ...openingProps,
        id: openingTransactionId,
        payloadHash: hashWagerTransactionPayload(
          describeOpeningPayload(openingProps),
        ),
        createdAt: openedAt,
      });
      opening.markProcessed({
        referenceTransactionId: undefined,
        observedBalance: openingEntry.balanceAfter,
        processedAt: openedAt,
      });
      await repositories.wagerTransactions.add(opening);
      await repositories.wallets.appendLedgerEntry(openingEntry);
      const eventContext = () => ({
        eventId: this.identifiers.generate(),
        correlationId: command.correlationId,
        occurredAt: openedAt,
      });
      await repositories.outbox.add([
        OutboxMessage.enqueue(
          WagerTransactionProcessed.from(opening, eventContext()),
        ),
        OutboxMessage.enqueue(
          WalletBalanceChanged.from(wallet, openingEntry, eventContext()),
        ),
      ]);
      return wallet;
    });
  }
}
