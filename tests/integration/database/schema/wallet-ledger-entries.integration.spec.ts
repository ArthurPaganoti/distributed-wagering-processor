import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { migrateTestDatabase } from '../../../support/migrated-test-database.js';
import {
  databaseError,
  type SchemaTestSession,
  SchemaTestDatabase,
  type WalletRow,
} from '../../../support/schema-test-database.js';

const database = SchemaTestDatabase.connect();

async function processedBetWithoutEntry(
  session: SchemaTestSession,
  wallet: WalletRow,
  amount = '25.00',
): Promise<string> {
  const bet = await session.insertTransaction(wallet.id, {
    amount,
    status: 'PROCESSED',
    observed_balance: '75.00',
    processed_at: new Date(),
  });

  return bet.id;
}

function debitEntry(
  wallet: WalletRow,
  transactionId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    wallet_id: wallet.id,
    transaction_id: transactionId,
    direction: 'DEBIT',
    amount: '25.00',
    balance_before: '100.00',
    balance_after: '75.00',
    wallet_version: 2,
    ...overrides,
  };
}

describe('wallet_ledger_entries table', () => {
  beforeAll(async () => {
    await migrateTestDatabase();
  });

  afterAll(async () => {
    await database.close();
  });

  describe('a valid ledger', () => {
    it('accepts a chain of entries that matches the wallet balance', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.openWallet('100.00');

        await session.moveBalance(wallet, {
          kind: 'BET',
          direction: 'DEBIT',
          amount: '80.00',
          balanceBefore: '100.00',
          balanceAfter: '20.00',
          walletVersion: 2,
        });
        await session.moveBalance(wallet, {
          kind: 'WIN',
          direction: 'CREDIT',
          amount: '50.00',
          balanceBefore: '20.00',
          balanceAfter: '70.00',
          walletVersion: 3,
        });

        await session.checkDeferredConstraints();

        const rows = await session.execute(
          'SELECT balance, version FROM wallets WHERE id = $1',
          [wallet.id],
        );

        expect(rows[0]).toEqual({ balance: '70.00', version: 3 });
      });
    });

    it('accepts the first entry of a wallet opened with zero balance at version two', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();

        await session.moveBalance(wallet, {
          kind: 'WIN',
          direction: 'CREDIT',
          amount: '10.00',
          balanceBefore: '0.00',
          balanceAfter: '10.00',
          walletVersion: 2,
        });

        await session.checkDeferredConstraints();
      });
    });

    it('accepts a debit that takes the balance exactly to zero', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.openWallet('100.00');

        await session.moveBalance(wallet, {
          kind: 'BET',
          direction: 'DEBIT',
          amount: '100.00',
          balanceBefore: '100.00',
          balanceAfter: '0.00',
          walletVersion: 2,
        });

        await session.checkDeferredConstraints();
      });
    });
  });

  describe('each entry', () => {
    it.each([
      ['a debit', { balance_after: '75.01' }],
      ['a credit', { direction: 'CREDIT' }],
    ])(
      'refuses %s whose arithmetic does not close',
      async (_description, overrides) => {
        await database.inRolledBackTransaction(async (session) => {
          const wallet = await session.openWallet('100.00');
          const betId = await processedBetWithoutEntry(session, wallet);

          const error = await databaseError(
            session.insertLedgerEntry(debitEntry(wallet, betId, overrides)),
          );

          expect(error.constraint).toBe('wallet_ledger_entries_balanced');
        });
      },
    );

    it.each(['0.00', '-25.00'])('refuses the amount %s', async (amount) => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.openWallet('100.00');
        const betId = await processedBetWithoutEntry(session, wallet);

        const error = await databaseError(
          session.insertLedgerEntry(debitEntry(wallet, betId, { amount })),
        );

        expect(error.constraint).toBe('wallet_ledger_entries_amount_positive');
      });
    });

    it('refuses a debit that leaves the balance negative', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.openWallet('100.00');
        const betId = await processedBetWithoutEntry(session, wallet, '125.00');

        const error = await databaseError(
          session.insertLedgerEntry(
            debitEntry(wallet, betId, {
              amount: '125.00',
              balance_after: '-25.00',
            }),
          ),
        );

        expect(error.constraint).toBe(
          'wallet_ledger_entries_balances_not_negative',
        );
      });
    });

    it('refuses an unknown direction', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.openWallet('100.00');
        const betId = await processedBetWithoutEntry(session, wallet);

        const error = await databaseError(
          session.insertLedgerEntry(
            debitEntry(wallet, betId, { direction: 'TRANSFER' }),
          ),
        );

        expect([
          'wallet_ledger_entries_direction_valid',
          'wallet_ledger_entries_balanced',
        ]).toContain(error.constraint ?? '');
      });
    });

    it('refuses a wallet version below one', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();
        const winId = await processedBetWithoutEntry(session, wallet);

        const error = await databaseError(
          session.insertLedgerEntry(
            debitEntry(wallet, winId, {
              direction: 'CREDIT',
              balance_before: '0.00',
              balance_after: '25.00',
              wallet_version: 0,
            }),
          ),
        );

        expect(error.constraint).toBe(
          'wallet_ledger_entries_wallet_version_positive',
        );
      });
    });

    it('refuses an entry in a currency other than the wallet currency', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.openWallet('100.00');
        const betId = await processedBetWithoutEntry(session, wallet);

        const error = await databaseError(
          session.insertLedgerEntry(
            debitEntry(wallet, betId, { currency: 'USD' }),
          ),
        );

        expect(error.constraint).toBe(
          'wallet_ledger_entries_wallet_currency_foreign_key',
        );
      });
    });

    it('refuses an entry for a transaction of another wallet', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.openWallet('100.00');
        const otherWallet = await session.insertWallet();
        const otherBetId = await processedBetWithoutEntry(session, otherWallet);

        const error = await databaseError(
          session.insertLedgerEntry(debitEntry(wallet, otherBetId)),
        );

        expect(error.constraint).toBe(
          'wallet_ledger_entries_transaction_wallet_foreign_key',
        );
      });
    });
  });

  describe('uniqueness', () => {
    it('refuses a second entry for the same transaction', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.openWallet('100.00');
        const betId = await processedBetWithoutEntry(session, wallet);

        await session.insertLedgerEntry(debitEntry(wallet, betId));

        const error = await databaseError(
          session.insertLedgerEntry(
            debitEntry(wallet, betId, {
              balance_before: '75.00',
              balance_after: '50.00',
              wallet_version: 3,
            }),
          ),
        );

        expect(error.constraint).toBe(
          'wallet_ledger_entries_one_per_transaction',
        );
      });
    });

    it('refuses two entries with the same wallet version, as a lost update would produce', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.openWallet('100.00');
        const firstBetId = await processedBetWithoutEntry(session, wallet);
        const secondBetId = await processedBetWithoutEntry(session, wallet);

        await session.insertLedgerEntry(debitEntry(wallet, firstBetId));

        const error = await databaseError(
          session.insertLedgerEntry(debitEntry(wallet, secondBetId)),
        );

        expect(error.constraint).toBe('wallet_ledger_entries_one_per_version');
      });
    });
  });

  describe('chain', () => {
    it('refuses an entry that does not start where the previous one ended', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.openWallet('100.00');
        const betId = await processedBetWithoutEntry(session, wallet);

        const error = await databaseError(
          session.insertLedgerEntry(
            debitEntry(wallet, betId, {
              balance_before: '200.00',
              balance_after: '175.00',
            }),
          ),
        );

        expect(error.message).toContain(
          'starts at 200.00 but the previous entry ended at 100.00',
        );
      });
    });

    it('refuses an entry that skips a version', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.openWallet('100.00');
        const betId = await processedBetWithoutEntry(session, wallet);

        const error = await databaseError(
          session.insertLedgerEntry(
            debitEntry(wallet, betId, { wallet_version: 3 }),
          ),
        );

        expect(error.message).toContain('does not continue the ledger');
      });
    });

    it('refuses a first entry that does not start at zero', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();
        const betId = await processedBetWithoutEntry(session, wallet);

        const error = await databaseError(
          session.insertLedgerEntry(debitEntry(wallet, betId)),
        );

        expect(error.message).toContain('does not continue the ledger');
      });
    });
  });

  describe('match with the transaction and the wallet', () => {
    it.each([
      [
        'a pending transaction',
        { status: 'PENDING', observed_balance: null, processed_at: null },
      ],
      ['a processed loss', { kind: 'LOSS' }],
      ['a different amount', { amount: '30.00' }],
    ])(
      'refuses an entry for %s',
      async (_description, transactionOverrides) => {
        await database.inRolledBackTransaction(async (session) => {
          const wallet = await session.openWallet('100.00');

          const error = await databaseError(
            session
              .moveBalance(wallet, {
                kind: 'BET',
                direction: 'DEBIT',
                amount: '25.00',
                balanceBefore: '100.00',
                balanceAfter: '75.00',
                walletVersion: 2,
                transaction: transactionOverrides,
              })
              .then(() => session.checkDeferredConstraints()),
          );

          expect(error.message).toMatch(/ledger entry .*does not match/);
        });
      },
    );

    it('refuses an entry that the wallet never reached', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.openWallet('100.00');

        await session.execute(
          'SET CONSTRAINTS wallets_balance_matches_ledger IMMEDIATE',
        );

        const betId = await processedBetWithoutEntry(session, wallet);

        await session.insertLedgerEntry(debitEntry(wallet, betId));

        const error = await databaseError(session.checkDeferredConstraints());

        expect(error.message).toContain('is ahead of wallet');
      });
    });
  });

  describe('immutability', () => {
    it.each([
      [
        'change',
        "UPDATE wallet_ledger_entries SET balance_after = '1000.00' WHERE wallet_id = $1",
      ],
      ['delete', 'DELETE FROM wallet_ledger_entries WHERE wallet_id = $1'],
    ])('refuses to %s an entry', async (_description, statement) => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.openWallet('100.00');

        const error = await databaseError(
          session.execute(statement, [wallet.id]),
        );

        expect(error.message).toContain(
          'ledger entries are never changed or deleted',
        );
      });
    });

    it('refuses to truncate the ledger', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const error = await databaseError(
          session.execute('TRUNCATE wallet_ledger_entries'),
        );

        expect(error.message).toContain(
          'ledger entries are never changed or deleted',
        );
      });
    });
  });
});
