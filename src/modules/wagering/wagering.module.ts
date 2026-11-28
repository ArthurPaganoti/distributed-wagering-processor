import { Module } from '@nestjs/common';
import { ClockPort } from '../../shared/application/ports/clock.port.js';
import { IdentifierGeneratorPort } from '../../shared/application/ports/identifier-generator.port.js';
import { ProviderWagerTransactionsController } from './adapters/inbound/http/provider-wager-transactions.controller.js';
import { WagerTransactionsController } from './adapters/inbound/http/wager-transactions.controller.js';
import { WalletOpeningController } from './adapters/inbound/http/wallet-opening.controller.js';
import { WagerTransactionReaderPort } from './application/ports/wager-transaction-reader.port.js';
import { WageringUnitOfWorkPort } from './application/ports/wagering-unit-of-work.port.js';
import { FindProviderWagerTransactionUseCase } from './application/use-cases/find-provider-wager-transaction/find-provider-wager-transaction.use-case.js';
import { GetWagerTransactionUseCase } from './application/use-cases/get-wager-transaction/get-wager-transaction.use-case.js';
import { OpenWalletUseCase } from './application/use-cases/open-wallet/open-wallet.use-case.js';
import { wagerSubmissionProviders } from './wager-submission.providers.js';

@Module({
  controllers: [
    WalletOpeningController,
    WagerTransactionsController,
    ProviderWagerTransactionsController,
  ],
  providers: [
    ...wagerSubmissionProviders,
    {
      provide: OpenWalletUseCase,
      inject: [WageringUnitOfWorkPort, ClockPort, IdentifierGeneratorPort],
      useFactory: (
        unitOfWork: WageringUnitOfWorkPort,
        clock: ClockPort,
        identifiers: IdentifierGeneratorPort,
      ) => new OpenWalletUseCase(unitOfWork, clock, identifiers),
    },
    {
      provide: GetWagerTransactionUseCase,
      inject: [WagerTransactionReaderPort],
      useFactory: (transactions: WagerTransactionReaderPort) =>
        new GetWagerTransactionUseCase(transactions),
    },
    {
      provide: FindProviderWagerTransactionUseCase,
      inject: [WagerTransactionReaderPort],
      useFactory: (transactions: WagerTransactionReaderPort) =>
        new FindProviderWagerTransactionUseCase(transactions),
    },
  ],
})
export class WageringModule {}
