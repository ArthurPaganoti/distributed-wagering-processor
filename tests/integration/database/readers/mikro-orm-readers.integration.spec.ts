import { MikroORM } from '@mikro-orm/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { DatabaseConfiguration } from '../../../../infrastructure/configuration/database/database-configuration.js';
import { createMikroOrmOptions } from '../../../../infrastructure/database/mikro-orm.options.js';
import { MikroOrmWagerTransactionReader } from '../../../../infrastructure/database/readers/mikro-orm-wager-transaction.reader.js';
import { MikroOrmWalletReader } from '../../../../infrastructure/database/readers/mikro-orm-wallet.reader.js';
import { WagerTransactionKind } from '../../../../src/modules/wagering/domain/value-objects/wager-transaction-kind.js';
import { WagerTransactionStatus } from '../../../../src/modules/wagering/domain/value-objects/wager-transaction-status.js';
import { LedgerDirection } from '../../../../src/modules/wallet/domain/value-objects/ledger-direction.js';
import { TemporarilyUnavailableError } from '../../../../src/shared/application/errors/temporarily-unavailable.error.js';
import { rejectionOf } from '../../../support/rejection.js';
import { testEnvironment } from '../../../support/test-environment.js';
import {
  brl,
  WageringTestApplication,
} from '../../../support/wagering-test-application.js';

let application: WageringTestApplication;
let wallets: MikroOrmWalletReader;
let transactions: MikroOrmWagerTransactionReader;

beforeAll(async () => {
  application = await WageringTestApplication.start();
  wallets = new MikroOrmWalletReader(application.objectRelationalMapper);
  transactions = new MikroOrmWagerTransactionReader(
    application.objectRelationalMapper,
  );
});

afterAll(async () => {
  await application.stop();
});

describe('MikroOrmWalletReader', () => {
  it('reads a wallet with its current balance and version', async () => {
    const wallet = await application.openWalletWith('100.00');

    await application.submitWagerTransaction.execute(
      application.command(wallet, { money: brl('30.00') }),
    );

    const found = await wallets.findById(wallet.id);

    expect(found?.balance.equals(brl('70.00'))).toBe(true);
    expect(found?.version).toBe(2);
    expect(found?.playerId).toBe(wallet.playerId);
  });

  it('finds nothing for a wallet that does not exist', async () => {
    expect(await wallets.findById(crypto.randomUUID())).toBeUndefined();
  });

  it('lists the ledger in version order, after a version and up to a limit', async () => {
    const wallet = await application.openWalletWith('100.00');

    for (let index = 0; index < 4; index += 1) {
      await application.submitWagerTransaction.execute(
        application.command(wallet, { money: brl('1.00') }),
      );
    }

    const all = await wallets.listLedgerEntries(wallet.id, 0, 10);
    const page = await wallets.listLedgerEntries(wallet.id, 2, 2);

    expect(all.map((entry) => entry.walletVersion)).toEqual([1, 2, 3, 4, 5]);
    expect(all[0]?.direction).toBe(LedgerDirection.Credit);
    expect(all[4]?.balanceAfter.equals(brl('96.00'))).toBe(true);
    expect(all.every((entry) => entry.isBalanced())).toBe(true);
    expect(page.map((entry) => entry.walletVersion)).toEqual([3, 4]);
  });

  it('does not mix the ledger of another wallet', async () => {
    const wallet = await application.openWalletWith('10.00');

    await application.openWalletWith('20.00');

    const entries = await wallets.listLedgerEntries(wallet.id, 0, 10);

    expect(entries.map((entry) => entry.walletId)).toEqual([wallet.id]);
  });
});

describe('MikroOrmWagerTransactionReader', () => {
  it('finds a transaction by its internal id and by its external id', async () => {
    const wallet = await application.openWalletWith('100.00');
    const command = application.command(wallet, {
      kind: WagerTransactionKind.Refund,
      referenceExternalTransactionId: 'missing-bet',
    });
    const result = await application.submitWagerTransaction.execute(command);

    const byId = await transactions.findById(result.transactionId);
    const byExternalId = await transactions.findByExternalTransactionId(
      'provider-a',
      command.externalTransactionId,
    );

    expect(byId?.status).toBe(WagerTransactionStatus.PendingReference);
    expect(byId?.referenceExternalTransactionId).toBe('missing-bet');
    expect(byExternalId?.id).toBe(result.transactionId);
  });

  it('finds nothing for an id or an external id that does not exist', async () => {
    expect(await transactions.findById(crypto.randomUUID())).toBeUndefined();
    expect(
      await transactions.findByExternalTransactionId('provider-a', 'missing'),
    ).toBeUndefined();
  });
});

describe('readers without a database', () => {
  it('answer that the database is temporarily unavailable', async () => {
    const unreachable = await MikroORM.init(
      createMikroOrmOptions(
        DatabaseConfiguration.fromEnvironment({
          ...testEnvironment,
          POSTGRES_PORT: '5999',
        }),
      ),
    );

    try {
      expect(
        await rejectionOf(
          new MikroOrmWalletReader(unreachable).findById(crypto.randomUUID()),
        ),
      ).toBeInstanceOf(TemporarilyUnavailableError);
      expect(
        await rejectionOf(
          new MikroOrmWagerTransactionReader(unreachable).findById(
            crypto.randomUUID(),
          ),
        ),
      ).toBeInstanceOf(TemporarilyUnavailableError);
    } finally {
      await unreachable.close(true);
    }
  });
});
