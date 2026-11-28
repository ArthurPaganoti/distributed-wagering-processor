import { InboxRepositoryPort } from '../../src/integration/application/ports/inbox-repository.port.js';
import { OutboxRepositoryPort } from '../../src/integration/application/ports/outbox-repository.port.js';
import {
  InboxMessage,
  type InboxMessageState,
} from '../../src/integration/domain/inbox/inbox-message.js';
import type { OutboxMessage } from '../../src/integration/domain/outbox/outbox-message.js';
import { ExternalTransactionConflictError } from '../../src/modules/wagering/application/errors/external-transaction-conflict.error.js';
import { WagerTransactionReaderPort } from '../../src/modules/wagering/application/ports/wager-transaction-reader.port.js';
import { WagerTransactionRepositoryPort } from '../../src/modules/wagering/application/ports/wager-transaction-repository.port.js';
import {
  type WageringRepositories,
  WageringUnitOfWorkPort,
} from '../../src/modules/wagering/application/ports/wagering-unit-of-work.port.js';
import {
  WagerTransaction,
  type WagerTransactionState,
} from '../../src/modules/wagering/domain/entities/wager-transaction.js';
import { WagerTransactionKind } from '../../src/modules/wagering/domain/value-objects/wager-transaction-kind.js';
import { WagerTransactionStatus } from '../../src/modules/wagering/domain/value-objects/wager-transaction-status.js';
import { ConcurrentWalletUpdateError } from '../../src/modules/wallet/application/errors/concurrent-wallet-update.error.js';
import { WalletAlreadyExistsError } from '../../src/modules/wallet/application/errors/wallet-already-exists.error.js';
import {
  WalletReaderPort,
  type WalletReconciliationTotals,
} from '../../src/modules/wallet/application/ports/wallet-reader.port.js';
import { WalletRepositoryPort } from '../../src/modules/wallet/application/ports/wallet-repository.port.js';
import type { WalletLedgerEntry } from '../../src/modules/wallet/domain/entities/wallet-ledger-entry.js';
import {
  Wallet,
  type WalletState,
} from '../../src/modules/wallet/domain/entities/wallet.js';
import { LedgerDirection } from '../../src/modules/wallet/domain/value-objects/ledger-direction.js';
import { ClockPort } from '../../src/shared/application/ports/clock.port.js';
import { IdentifierGeneratorPort } from '../../src/shared/application/ports/identifier-generator.port.js';
import { Money } from '../../src/shared/domain/money/money.js';

export class FixedClock extends ClockPort {
  constructor(private current: Date) {
    super();
  }

  now(): Date {
    return new Date(this.current.getTime());
  }

  set(date: Date): void {
    this.current = new Date(date.getTime());
  }
}

export class SequentialIdentifierGenerator extends IdentifierGeneratorPort {
  private counter = 0;

  constructor(private readonly prefix = 'identifier') {
    super();
  }

  generate(): string {
    this.counter += 1;

    return `${this.prefix}-${String(this.counter)}`;
  }
}

function walletState(wallet: Wallet): WalletState {
  return {
    id: wallet.id,
    playerId: wallet.playerId,
    currency: wallet.currency,
    balance: wallet.balance,
    version: wallet.version,
    createdAt: wallet.createdAt,
    updatedAt: wallet.updatedAt,
  };
}

function transactionState(
  transaction: WagerTransaction,
): WagerTransactionState {
  return {
    id: transaction.id,
    providerId: transaction.providerId,
    externalTransactionId: transaction.externalTransactionId,
    idempotencyKey: transaction.idempotencyKey,
    payloadHash: transaction.payloadHash,
    walletId: transaction.walletId,
    playerId: transaction.playerId,
    roundId: transaction.roundId,
    gameId: transaction.gameId,
    kind: transaction.kind,
    money: transaction.money,
    referenceExternalTransactionId: transaction.referenceExternalTransactionId,
    createdAt: transaction.createdAt,
    status: transaction.status,
    referenceTransactionId: transaction.referenceTransactionId,
    failureCode: transaction.failureCode,
    observedBalance: transaction.observedBalance,
    processedAt: transaction.processedAt,
    referenceAttempts: transaction.referenceAttempts,
    nextReferenceAttemptAt: transaction.nextReferenceAttemptAt,
  };
}

interface StoreContents {
  inboxMessages: Map<string, InboxMessageState>;
  wallets: Map<string, WalletState>;
  transactions: Map<string, WagerTransactionState>;
  ledgerEntries: WalletLedgerEntry[];
  outboxMessages: OutboxMessage[];
}

export class InMemoryWageringStore {
  contents: StoreContents = {
    inboxMessages: new Map(),
    wallets: new Map(),
    transactions: new Map(),
    ledgerEntries: [],
    outboxMessages: [],
  };

  get ledgerEntries(): readonly WalletLedgerEntry[] {
    return this.contents.ledgerEntries;
  }

  inboxMessage(
    consumerName: string,
    messageId: string,
  ): InboxMessage | undefined {
    const state = this.contents.inboxMessages.get(
      `${consumerName}/${messageId}`,
    );

    return state === undefined ? undefined : InboxMessage.rehydrate(state);
  }

  get outboxMessages(): readonly OutboxMessage[] {
    return this.contents.outboxMessages;
  }

  wallet(walletId: string): Wallet | undefined {
    const state = this.contents.wallets.get(walletId);

    return state === undefined ? undefined : Wallet.rehydrate(state);
  }

  transactions(): WagerTransaction[] {
    return [...this.contents.transactions.values()].map((state) =>
      WagerTransaction.rehydrate(state),
    );
  }

  transaction(transactionId: string): WagerTransaction | undefined {
    const state = this.contents.transactions.get(transactionId);

    return state === undefined ? undefined : WagerTransaction.rehydrate(state);
  }

  saveWallet(wallet: Wallet): void {
    this.contents.wallets.set(wallet.id, walletState(wallet));
  }

  saveTransaction(transaction: WagerTransaction): void {
    this.contents.transactions.set(
      transaction.id,
      transactionState(transaction),
    );
  }

  snapshot(): StoreContents {
    return {
      inboxMessages: new Map(this.contents.inboxMessages),
      wallets: new Map(this.contents.wallets),
      transactions: new Map(this.contents.transactions),
      ledgerEntries: [...this.contents.ledgerEntries],
      outboxMessages: [...this.contents.outboxMessages],
    };
  }
}

export class InMemoryWalletRepository extends WalletRepositoryPort {
  constructor(private readonly store: InMemoryWageringStore) {
    super();
  }

  findForUpdate(walletId: string): Promise<Wallet | undefined> {
    return Promise.resolve(this.store.wallet(walletId));
  }

  add(wallet: Wallet): Promise<void> {
    for (const existing of this.store.contents.wallets.values()) {
      if (
        existing.playerId === wallet.playerId &&
        existing.currency === wallet.currency
      ) {
        return Promise.reject(
          new WalletAlreadyExistsError(wallet.playerId, wallet.currency),
        );
      }
    }

    this.store.saveWallet(wallet);

    return Promise.resolve();
  }

  appendLedgerEntry(entry: WalletLedgerEntry): Promise<void> {
    this.store.contents.ledgerEntries.push(entry);

    return Promise.resolve();
  }

  recordMovement(wallet: Wallet, entry: WalletLedgerEntry): Promise<void> {
    const expectedVersion = entry.walletVersion - 1;

    if (
      this.store.contents.wallets.get(wallet.id)?.version !== expectedVersion
    ) {
      return Promise.reject(
        new ConcurrentWalletUpdateError(wallet.id, expectedVersion),
      );
    }

    this.store.saveWallet(wallet);

    return this.appendLedgerEntry(entry);
  }
}

export class InMemoryWagerTransactionRepository extends WagerTransactionRepositoryPort {
  constructor(private readonly store: InMemoryWageringStore) {
    super();
  }

  async claim(transaction: WagerTransaction): Promise<boolean> {
    const existing = await this.findByIdempotencyKey(
      transaction.providerId,
      transaction.idempotencyKey,
    );

    if (existing !== undefined) {
      return false;
    }

    await this.add(transaction);

    return true;
  }

  async add(transaction: WagerTransaction): Promise<void> {
    const sameExternalTransaction = await this.findByExternalTransactionId(
      transaction.providerId,
      transaction.externalTransactionId,
    );

    if (sameExternalTransaction !== undefined) {
      throw new ExternalTransactionConflictError(
        transaction.providerId,
        transaction.externalTransactionId,
      );
    }

    this.store.saveTransaction(transaction);
  }

  update(transaction: WagerTransaction): Promise<void> {
    this.store.saveTransaction(transaction);

    return Promise.resolve();
  }

  findById(transactionId: string): Promise<WagerTransaction | undefined> {
    return Promise.resolve(this.store.transaction(transactionId));
  }

  findByIdempotencyKey(
    providerId: string,
    idempotencyKey: string,
  ): Promise<WagerTransaction | undefined> {
    return Promise.resolve(
      this.store
        .transactions()
        .find(
          (transaction) =>
            transaction.providerId === providerId &&
            transaction.idempotencyKey === idempotencyKey,
        ),
    );
  }

  findByExternalTransactionId(
    providerId: string,
    externalTransactionId: string,
  ): Promise<WagerTransaction | undefined> {
    return Promise.resolve(
      this.store
        .transactions()
        .find(
          (transaction) =>
            transaction.providerId === providerId &&
            transaction.externalTransactionId === externalTransactionId,
        ),
    );
  }

  makeWaitingReferencesDue(reference: WagerTransaction): Promise<void> {
    const waiting = this.store
      .transactions()
      .filter(
        (transaction) =>
          transaction.status === WagerTransactionStatus.PendingReference &&
          transaction.providerId === reference.providerId &&
          transaction.referenceExternalTransactionId ===
            reference.externalTransactionId,
      );

    for (const transaction of waiting) {
      const transactions = this.store.contents.transactions;
      const state = transactions.get(transaction.id);

      if (state !== undefined) {
        transactions.set(transaction.id, {
          ...state,
          nextReferenceAttemptAt: undefined,
        });
      }
    }

    return Promise.resolve();
  }

  hasProcessedReversal(referenceTransactionId: string): Promise<boolean> {
    return Promise.resolve(
      this.store
        .transactions()
        .some(
          (transaction) =>
            transaction.referenceTransactionId === referenceTransactionId &&
            transaction.status === WagerTransactionStatus.Processed &&
            (transaction.kind === WagerTransactionKind.Refund ||
              transaction.kind === WagerTransactionKind.Rollback),
        ),
    );
  }
}

function inboxKey(consumerName: string, messageId: string): string {
  return `${consumerName}/${messageId}`;
}

function inboxState(message: InboxMessage): InboxMessageState {
  return {
    messageId: message.messageId,
    consumerName: message.consumerName,
    payloadHash: message.payloadHash,
    receivedAt: message.receivedAt,
    processedAt: message.processedAt,
  };
}

export class InMemoryInboxRepository extends InboxRepositoryPort {
  constructor(private readonly store: InMemoryWageringStore) {
    super();
  }

  receive(message: InboxMessage): Promise<boolean> {
    const key = inboxKey(message.consumerName, message.messageId);

    if (this.store.contents.inboxMessages.has(key)) {
      return Promise.resolve(false);
    }

    this.store.contents.inboxMessages.set(key, inboxState(message));

    return Promise.resolve(true);
  }

  find(
    consumerName: string,
    messageId: string,
  ): Promise<InboxMessage | undefined> {
    const state = this.store.contents.inboxMessages.get(
      inboxKey(consumerName, messageId),
    );

    return Promise.resolve(
      state === undefined ? undefined : InboxMessage.rehydrate(state),
    );
  }

  markProcessed(message: InboxMessage): Promise<void> {
    this.store.contents.inboxMessages.set(
      inboxKey(message.consumerName, message.messageId),
      inboxState(message),
    );

    return Promise.resolve();
  }
}

export class InMemoryOutboxRepository extends OutboxRepositoryPort {
  constructor(private readonly store: InMemoryWageringStore) {
    super();
  }

  add(messages: readonly OutboxMessage[]): Promise<void> {
    this.store.contents.outboxMessages.push(...messages);

    return Promise.resolve();
  }
}

export class InMemoryWageringUnitOfWork extends WageringUnitOfWorkPort {
  runs = 0;

  constructor(readonly store: InMemoryWageringStore) {
    super();
  }

  repositories(): WageringRepositories {
    return {
      wallets: new InMemoryWalletRepository(this.store),
      wagerTransactions: new InMemoryWagerTransactionRepository(this.store),
      outbox: new InMemoryOutboxRepository(this.store),
      inbox: new InMemoryInboxRepository(this.store),
    };
  }

  async run<Result>(
    work: (repositories: WageringRepositories) => Promise<Result>,
  ): Promise<Result> {
    this.runs += 1;

    const snapshot = this.store.snapshot();

    try {
      return await work(this.repositories());
    } catch (error) {
      this.store.contents = snapshot;
      throw error;
    }
  }
}

export class InMemoryWalletReader extends WalletReaderPort {
  constructor(private readonly store: InMemoryWageringStore) {
    super();
  }

  findById(walletId: string): Promise<Wallet | undefined> {
    return Promise.resolve(this.store.wallet(walletId));
  }

  listLedgerEntries(
    walletId: string,
    afterWalletVersion: number,
    limit: number,
  ): Promise<WalletLedgerEntry[]> {
    return Promise.resolve(
      this.store.ledgerEntries
        .filter(
          (entry) =>
            entry.walletId === walletId &&
            entry.walletVersion > afterWalletVersion,
        )
        .toSorted((left, right) => left.walletVersion - right.walletVersion)
        .slice(0, limit),
    );
  }

  reconciliationTotalsOf(
    walletId: string,
  ): Promise<WalletReconciliationTotals | undefined> {
    const wallet = this.store.wallet(walletId);

    if (wallet === undefined) {
      return Promise.resolve(undefined);
    }

    const entries = this.store.ledgerEntries.filter(
      (entry) => entry.walletId === walletId,
    );
    const calculatedBalance = entries.reduce(
      (balance, entry) =>
        entry.direction === LedgerDirection.Credit
          ? balance.add(entry.money)
          : balance.subtract(entry.money),
      Money.zero(wallet.currency),
    );

    return Promise.resolve({
      storedBalance: wallet.balance,
      calculatedBalance,
      checkedEntries: entries.length,
    });
  }
}

export class InMemoryWagerTransactionReader extends WagerTransactionReaderPort {
  constructor(private readonly store: InMemoryWageringStore) {
    super();
  }

  findById(transactionId: string): Promise<WagerTransaction | undefined> {
    return Promise.resolve(this.store.transaction(transactionId));
  }

  findByExternalTransactionId(
    providerId: string,
    externalTransactionId: string,
  ): Promise<WagerTransaction | undefined> {
    return new InMemoryWagerTransactionRepository(
      this.store,
    ).findByExternalTransactionId(providerId, externalTransactionId);
  }
}
