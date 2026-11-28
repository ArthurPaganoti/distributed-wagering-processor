import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import {
  type WageringRepositories,
  WageringUnitOfWorkPort,
} from '../../src/modules/wagering/application/ports/wagering-unit-of-work.port.js';
import { MikroOrmInboxRepository } from './repositories/mikro-orm-inbox.repository.js';
import { MikroOrmOutboxRepository } from './repositories/mikro-orm-outbox.repository.js';
import { MikroOrmWagerTransactionRepository } from './repositories/mikro-orm-wager-transaction.repository.js';
import { MikroOrmWalletRepository } from './repositories/mikro-orm-wallet.repository.js';
import { translateTransientFailure } from './translate-transient-failure.js';

export class MikroOrmWageringUnitOfWork extends WageringUnitOfWorkPort {
  constructor(private readonly objectRelationalMapper: MikroORM) {
    super();
  }

  async run<Result>(
    work: (repositories: WageringRepositories) => Promise<Result>,
  ): Promise<Result> {
    return translateTransientFailure(() =>
      this.objectRelationalMapper.em
        .fork()
        .transactional(async (entityManager) =>
          work(MikroOrmWageringUnitOfWork.repositoriesFor(entityManager)),
        ),
    );
  }

  private static repositoriesFor(
    entityManager: EntityManager,
  ): WageringRepositories {
    return {
      wallets: new MikroOrmWalletRepository(entityManager),
      wagerTransactions: new MikroOrmWagerTransactionRepository(entityManager),
      outbox: new MikroOrmOutboxRepository(entityManager),
      inbox: new MikroOrmInboxRepository(entityManager),
    };
  }
}
