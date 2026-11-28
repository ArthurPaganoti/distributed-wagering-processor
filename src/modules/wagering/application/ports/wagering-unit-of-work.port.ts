import type { InboxRepositoryPort } from '../../../../integration/application/ports/inbox-repository.port.js';
import type { OutboxRepositoryPort } from '../../../../integration/application/ports/outbox-repository.port.js';
import type { WalletRepositoryPort } from '../../../wallet/application/ports/wallet-repository.port.js';
import type { WagerTransactionRepositoryPort } from './wager-transaction-repository.port.js';

export interface WageringRepositories {
  readonly wallets: WalletRepositoryPort;
  readonly wagerTransactions: WagerTransactionRepositoryPort;
  readonly outbox: OutboxRepositoryPort;
  readonly inbox: InboxRepositoryPort;
}

export abstract class WageringUnitOfWorkPort {
  abstract run<Result>(
    work: (repositories: WageringRepositories) => Promise<Result>,
  ): Promise<Result>;
}
