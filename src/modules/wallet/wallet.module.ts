import { Module } from '@nestjs/common';
import { WalletsController } from './adapters/inbound/http/wallets.controller.js';
import { ReconciliationRecorderPort } from './application/ports/reconciliation-recorder.port.js';
import { WalletReaderPort } from './application/ports/wallet-reader.port.js';
import { GetWalletUseCase } from './application/use-cases/get-wallet/get-wallet.use-case.js';
import { ListWalletLedgerUseCase } from './application/use-cases/list-wallet-ledger/list-wallet-ledger.use-case.js';
import { ReconcileWalletUseCase } from './application/use-cases/reconcile-wallet/reconcile-wallet.use-case.js';

@Module({
  controllers: [WalletsController],
  providers: [
    {
      provide: GetWalletUseCase,
      inject: [WalletReaderPort],
      useFactory: (wallets: WalletReaderPort) => new GetWalletUseCase(wallets),
    },
    {
      provide: ListWalletLedgerUseCase,
      inject: [WalletReaderPort],
      useFactory: (wallets: WalletReaderPort) =>
        new ListWalletLedgerUseCase(wallets),
    },
    {
      provide: ReconcileWalletUseCase,
      inject: [WalletReaderPort, ReconciliationRecorderPort],
      useFactory: (
        wallets: WalletReaderPort,
        recorder: ReconciliationRecorderPort,
      ) => new ReconcileWalletUseCase(wallets, recorder),
    },
  ],
})
export class WalletModule {}
