import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { migrateTestDatabase } from '../../../support/migrated-test-database.js';
import {
  databaseError,
  SchemaTestDatabase,
} from '../../../support/schema-test-database.js';

const database = SchemaTestDatabase.connect();

describe('wallets table', () => {
  beforeAll(async () => {
    await migrateTestDatabase();
  });

  afterAll(async () => {
    await database.close();
  });

  it('accepts a wallet opened with zero balance and no ledger entry', async () => {
    await database.inRolledBackTransaction(async (session) => {
      await session.insertWallet();

      await session.checkDeferredConstraints();
    });
  });

  it('accepts a wallet opened with a positive balance and its opening entry', async () => {
    await database.inRolledBackTransaction(async (session) => {
      await session.openWallet('100.00');

      await session.checkDeferredConstraints();
    });
  });

  it('stores the balance as an exact decimal', async () => {
    await database.inRolledBackTransaction(async (session) => {
      const wallet = await session.openWallet('999999999999999999.99');

      expect(wallet.balance).toBe('999999999999999999.99');
    });
  });

  it('refuses a negative balance', async () => {
    await database.inRolledBackTransaction(async (session) => {
      const error = await databaseError(
        session.insertWallet({ balance: '-0.01' }),
      );

      expect(error.constraint).toBe('wallets_balance_not_negative');
    });
  });

  it('refuses a second wallet for the same player and currency', async () => {
    await database.inRolledBackTransaction(async (session) => {
      await session.insertWallet({ player_id: 'player-1' });

      const error = await databaseError(
        session.insertWallet({ player_id: 'player-1' }),
      );

      expect(error.constraint).toBe('wallets_player_currency_unique');
    });
  });

  it('accepts another wallet for the same player in another currency', async () => {
    await database.inRolledBackTransaction(async (session) => {
      await session.insertWallet({ player_id: 'player-1' });

      await session.insertWallet({ player_id: 'player-1', currency: 'USD' });
    });
  });

  it.each(['brl', 'BR', '986'])('refuses the currency %s', async (currency) => {
    await database.inRolledBackTransaction(async (session) => {
      const error = await databaseError(session.insertWallet({ currency }));

      expect(error.constraint).toBe('wallets_currency_format');
    });
  });

  it.each([0, 2])('refuses a wallet created at version %d', async (version) => {
    await database.inRolledBackTransaction(async (session) => {
      const error = await databaseError(
        session.insertWallet({ balance: '10.00', version }),
      );

      expect(error.message).toContain('must be created at version 1');
    });
  });

  it('refuses a version below one', async () => {
    await database.inRolledBackTransaction(async (session) => {
      const wallet = await session.openWallet('100.00');

      const error = await databaseError(
        session.execute(
          "UPDATE wallets SET balance = '0.00', version = 0 WHERE id = $1",
          [wallet.id],
        ),
      );

      expect(error.message).toContain('must move from version 1 to 2');
    });
  });

  it.each([
    ['player', "player_id = 'player-2'"],
    ['currency', "currency = 'USD'"],
    ['creation date', "created_at = now() - interval '1 day'"],
  ])('refuses to change the %s of a wallet', async (_description, change) => {
    await database.inRolledBackTransaction(async (session) => {
      const wallet = await session.insertWallet();

      const error = await databaseError(
        session.execute(`UPDATE wallets SET ${change} WHERE id = $1`, [
          wallet.id,
        ]),
      );

      expect(error.message).toContain(
        'cannot change its id, player, currency or creation date',
      );
    });
  });

  it('refuses a balance change that does not move to the next version', async () => {
    await database.inRolledBackTransaction(async (session) => {
      const wallet = await session.openWallet('100.00');

      const error = await databaseError(
        session.execute(
          "UPDATE wallets SET balance = '75.00', version = 3 WHERE id = $1",
          [wallet.id],
        ),
      );

      expect(error.message).toContain('must move from version 1 to 2');
    });
  });

  it('refuses a version change without a balance change', async () => {
    await database.inRolledBackTransaction(async (session) => {
      const wallet = await session.openWallet('100.00');

      const error = await databaseError(
        session.execute('UPDATE wallets SET version = 2 WHERE id = $1', [
          wallet.id,
        ]),
      );

      expect(error.message).toContain(
        'cannot change its version without changing its balance',
      );
    });
  });

  it('refuses a positive balance without the matching ledger entry', async () => {
    await database.inRolledBackTransaction(async (session) => {
      await session.insertWallet({ balance: '100.00' });

      const error = await databaseError(session.checkDeferredConstraints());

      expect(error.message).toContain('without the matching ledger entry');
    });
  });

  it('refuses a balance change without the matching ledger entry', async () => {
    await database.inRolledBackTransaction(async (session) => {
      const wallet = await session.openWallet('100.00');

      await session.execute(
        "UPDATE wallets SET balance = '1000.00', version = 2 WHERE id = $1",
        [wallet.id],
      );

      const error = await databaseError(session.checkDeferredConstraints());

      expect(error.message).toContain('without the matching ledger entry');
    });
  });

  it('refuses to delete a wallet', async () => {
    await database.inRolledBackTransaction(async (session) => {
      const wallet = await session.insertWallet();

      const error = await databaseError(
        session.execute('DELETE FROM wallets WHERE id = $1', [wallet.id]),
      );

      expect(error.message).toContain('wallets are never deleted');
    });
  });

  it('refuses to truncate the wallets', async () => {
    await database.inRolledBackTransaction(async (session) => {
      const error = await databaseError(
        session.execute('TRUNCATE wallets CASCADE'),
      );

      expect(error.message).toContain('are never');
    });
  });
});
