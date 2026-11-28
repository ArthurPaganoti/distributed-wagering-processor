import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import {
  InfrastructureFailureCode,
  RejectionCode,
} from '../../../../src/modules/wagering/domain/value-objects/failure-code.js';
import { WagerTransactionKind } from '../../../../src/modules/wagering/domain/value-objects/wager-transaction-kind.js';
import { WagerTransactionStatus } from '../../../../src/modules/wagering/domain/value-objects/wager-transaction-status.js';
import { migrateTestDatabase } from '../../../support/migrated-test-database.js';
import {
  databaseError,
  type SchemaTestSession,
  SchemaTestDatabase,
  type WalletRow,
} from '../../../support/schema-test-database.js';

const database = SchemaTestDatabase.connect();

const processedFields = {
  status: 'PROCESSED',
  observed_balance: '75.00',
  processed_at: new Date(),
};

async function processedBet(
  session: SchemaTestSession,
  wallet: WalletRow,
): Promise<string> {
  const { transaction } = await session.moveBalance(wallet, {
    kind: 'BET',
    direction: 'DEBIT',
    amount: '25.00',
    balanceBefore: '100.00',
    balanceAfter: '75.00',
    walletVersion: 2,
  });

  return transaction.id;
}

describe('wager_transactions table', () => {
  beforeAll(async () => {
    await migrateTestDatabase();
  });

  afterAll(async () => {
    await database.close();
  });

  describe('kinds, statuses and codes', () => {
    it.each(
      Object.values(WagerTransactionKind).filter(
        (kind) => kind !== WagerTransactionKind.Opening,
      ),
    )('accepts every kind of the domain, such as %s', async (kind) => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();

        await session.insertTransaction(wallet.id, {
          kind,
          reference_external_transaction_id:
            kind === 'BET' ? null : 'external-bet',
        });
      });
    });

    it('accepts an internal opening', async () => {
      await database.inRolledBackTransaction(async (session) => {
        await session.openWallet('100.00');

        await session.checkDeferredConstraints();
      });
    });

    it('refuses an unknown kind', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();

        const error = await databaseError(
          session.insertTransaction(wallet.id, { kind: 'JACKPOT' }),
        );

        expect(error.constraint).toBe('wager_transactions_kind_valid');
      });
    });

    it.each(
      Object.values(WagerTransactionStatus).filter(
        (status) =>
          status !== 'PROCESSED' &&
          status !== 'REJECTED' &&
          status !== 'FAILED',
      ),
    )('accepts the non terminal status %s', async (status) => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();

        await session.insertTransaction(wallet.id, {
          kind: 'REFUND',
          reference_external_transaction_id: 'external-bet',
          status,
        });
      });
    });

    it('refuses an unknown status', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();

        const error = await databaseError(
          session.insertTransaction(wallet.id, { status: 'CANCELLED' }),
        );

        expect([
          'wager_transactions_status_valid',
          'wager_transactions_failure_code_valid',
        ]).toContain(error.constraint ?? '');
      });
    });

    it.each(Object.values(RejectionCode))(
      'accepts a rejection with the code %s',
      async (failureCode) => {
        await database.inRolledBackTransaction(async (session) => {
          const wallet = await session.insertWallet();

          await session.insertTransaction(wallet.id, {
            status: 'REJECTED',
            failure_code: failureCode,
          });
          await session.checkDeferredConstraints();
        });
      },
    );

    it.each(Object.values(InfrastructureFailureCode))(
      'accepts a failure with the code %s',
      async (failureCode) => {
        await database.inRolledBackTransaction(async (session) => {
          const wallet = await session.insertWallet();

          await session.insertTransaction(wallet.id, {
            status: 'FAILED',
            failure_code: failureCode,
          });
        });
      },
    );

    it.each([
      ['a rejection without a code', { status: 'REJECTED' }],
      [
        'a rejection with the infrastructure code',
        { status: 'REJECTED', failure_code: 'PROCESSING_FAILED' },
      ],
      [
        'a failure with a business code',
        { status: 'FAILED', failure_code: 'INSUFFICIENT_FUNDS' },
      ],
      [
        'a pending transaction with a code',
        { status: 'PENDING', failure_code: 'INSUFFICIENT_FUNDS' },
      ],
      [
        'an unknown code',
        { status: 'REJECTED', failure_code: 'SOMETHING_ELSE' },
      ],
    ])('refuses %s', async (_description, overrides) => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();

        const error = await databaseError(
          session.insertTransaction(wallet.id, overrides),
        );

        expect(error.constraint).toBe('wager_transactions_failure_code_valid');
      });
    });
  });

  describe('provider and amount', () => {
    it('refuses an opening that does not come from the internal provider', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();

        const error = await databaseError(
          session.insertTransaction(wallet.id, { kind: 'OPENING' }),
        );

        expect(error.constraint).toBe(
          'wager_transactions_internal_provider_only_for_opening',
        );
      });
    });

    it('refuses the internal provider for anything but an opening', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();

        const error = await databaseError(
          session.insertTransaction(wallet.id, { provider_id: 'internal' }),
        );

        expect(error.constraint).toBe(
          'wager_transactions_internal_provider_only_for_opening',
        );
      });
    });

    it.each([
      ['a zero bet', { amount: '0.00' }],
      ['a negative bet', { amount: '-1.00' }],
      ['a negative loss', { kind: 'LOSS', amount: '-1.00' }],
    ])('refuses %s', async (_description, overrides) => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();

        const error = await databaseError(
          session.insertTransaction(wallet.id, overrides),
        );

        expect(error.constraint).toBe('wager_transactions_amount_valid');
      });
    });

    it('accepts a loss with a zero amount', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();

        await session.insertTransaction(wallet.id, {
          kind: 'LOSS',
          amount: '0.00',
        });
      });
    });

    it('refuses a currency outside the iso format', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();

        const error = await databaseError(
          session.insertTransaction(wallet.id, { currency: 'brl' }),
        );

        expect(error.constraint).toBe('wager_transactions_currency_format');
      });
    });

    it('refuses a payload hash that is not a sha 256 in hexadecimal', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();

        const error = await databaseError(
          session.insertTransaction(wallet.id, {
            payload_hash: 'Z'.repeat(64),
          }),
        );

        expect(error.constraint).toBe('wager_transactions_payload_hash_format');
      });
    });

    it('refuses a negative observed balance', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();

        const error = await databaseError(
          session.insertTransaction(wallet.id, {
            status: 'REJECTED',
            failure_code: 'INSUFFICIENT_FUNDS',
            observed_balance: '-1.00',
          }),
        );

        expect(error.constraint).toBe(
          'wager_transactions_observed_balance_not_negative',
        );
      });
    });
  });

  describe('idempotency', () => {
    it('refuses the same idempotency key twice for the same provider', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();

        await session.insertTransaction(wallet.id, {
          idempotency_key: 'provider-a:transaction-123',
        });

        const error = await databaseError(
          session.insertTransaction(wallet.id, {
            idempotency_key: 'provider-a:transaction-123',
          }),
        );

        expect(error.constraint).toBe(
          'wager_transactions_idempotency_key_unique',
        );
      });
    });

    it('accepts the same idempotency key for another provider', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();

        await session.insertTransaction(wallet.id, {
          idempotency_key: 'shared-key',
        });

        await session.insertTransaction(wallet.id, {
          provider_id: 'provider-b',
          idempotency_key: 'shared-key',
        });
      });
    });

    it('refuses the same external transaction id twice for the same provider', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();

        await session.insertTransaction(wallet.id, {
          external_transaction_id: 'transaction-123',
        });

        const error = await databaseError(
          session.insertTransaction(wallet.id, {
            external_transaction_id: 'transaction-123',
          }),
        );

        expect(error.constraint).toBe('wager_transactions_external_id_unique');
      });
    });

    it('accepts the same external transaction id for another provider', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();

        await session.insertTransaction(wallet.id, {
          external_transaction_id: 'transaction-123',
        });

        await session.insertTransaction(wallet.id, {
          provider_id: 'provider-b',
          external_transaction_id: 'transaction-123',
        });
      });
    });
  });

  describe('references', () => {
    it.each(['REFUND', 'ROLLBACK'])(
      'refuses a %s without a reference',
      async (kind) => {
        await database.inRolledBackTransaction(async (session) => {
          const wallet = await session.insertWallet();

          const error = await databaseError(
            session.insertTransaction(wallet.id, { kind }),
          );

          expect(error.constraint).toBe(
            'wager_transactions_reference_required',
          );
        });
      },
    );

    it('refuses a bet with a reference', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();

        const error = await databaseError(
          session.insertTransaction(wallet.id, {
            reference_external_transaction_id: 'external-other',
          }),
        );

        expect(error.constraint).toBe('wager_transactions_reference_forbidden');
      });
    });

    it('refuses a resolved reference without the external reference', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.openWallet('100.00');
        const betId = await processedBet(session, wallet);

        const error = await databaseError(
          session.insertTransaction(wallet.id, {
            kind: 'WIN',
            reference_transaction_id: betId,
          }),
        );

        expect(error.constraint).toBe(
          'wager_transactions_resolved_reference_has_external_reference',
        );
      });
    });

    it('refuses a transaction that references itself', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();
        const id = crypto.randomUUID();

        const error = await databaseError(
          session.insertTransaction(wallet.id, {
            id,
            kind: 'WIN',
            reference_external_transaction_id: 'external-self',
            reference_transaction_id: id,
          }),
        );

        expect(error.constraint).toBe(
          'wager_transactions_not_its_own_reference',
        );
      });
    });

    it('refuses a processed reversal without the resolved reference', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();

        const error = await databaseError(
          session.insertTransaction(wallet.id, {
            kind: 'REFUND',
            reference_external_transaction_id: 'external-bet',
            ...processedFields,
          }),
        );

        expect(error.constraint).toBe(
          'wager_transactions_processed_reversal_resolved',
        );
      });
    });
  });

  describe('single reversal', () => {
    it.each([
      ['a refund and then a rollback', 'REFUND', 'ROLLBACK'],
      ['two refunds', 'REFUND', 'REFUND'],
      ['two rollbacks', 'ROLLBACK', 'ROLLBACK'],
    ])(
      'refuses %s of the same bet',
      async (_description, firstKind, secondKind) => {
        await database.inRolledBackTransaction(async (session) => {
          const wallet = await session.openWallet('100.00');
          const betId = await processedBet(session, wallet);

          await session.moveBalance(wallet, {
            kind: firstKind,
            direction: 'CREDIT',
            amount: '25.00',
            balanceBefore: '75.00',
            balanceAfter: '100.00',
            walletVersion: 3,
            transaction: {
              reference_external_transaction_id: 'external-bet',
              reference_transaction_id: betId,
            },
          });

          const error = await databaseError(
            session.insertTransaction(wallet.id, {
              kind: secondKind,
              reference_external_transaction_id: 'external-bet',
              reference_transaction_id: betId,
              ...processedFields,
            }),
          );

          expect(error.constraint).toBe('wager_transactions_single_reversal');
        });
      },
    );

    it('accepts a rejected reversal next to the processed one', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.openWallet('100.00');
        const betId = await processedBet(session, wallet);

        await session.moveBalance(wallet, {
          kind: 'REFUND',
          direction: 'CREDIT',
          amount: '25.00',
          balanceBefore: '75.00',
          balanceAfter: '100.00',
          walletVersion: 3,
          transaction: {
            reference_external_transaction_id: 'external-bet',
            reference_transaction_id: betId,
          },
        });

        await session.insertTransaction(wallet.id, {
          kind: 'ROLLBACK',
          reference_external_transaction_id: 'external-bet',
          status: 'REJECTED',
          failure_code: 'ALREADY_REVERSED',
        });
        await session.checkDeferredConstraints();
      });
    });

    it('accepts a rollback of the refund, which is a different reference', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.openWallet('100.00');
        const betId = await processedBet(session, wallet);
        const { transaction: refund } = await session.moveBalance(wallet, {
          kind: 'REFUND',
          direction: 'CREDIT',
          amount: '25.00',
          balanceBefore: '75.00',
          balanceAfter: '100.00',
          walletVersion: 3,
          transaction: {
            reference_external_transaction_id: 'external-bet',
            reference_transaction_id: betId,
          },
        });

        await session.moveBalance(wallet, {
          kind: 'ROLLBACK',
          direction: 'DEBIT',
          amount: '25.00',
          balanceBefore: '100.00',
          balanceAfter: '75.00',
          walletVersion: 4,
          transaction: {
            reference_external_transaction_id: 'external-refund',
            reference_transaction_id: refund.id,
          },
        });
        await session.checkDeferredConstraints();
      });
    });
  });

  describe('status changes', () => {
    it.each([
      [
        'processed without the processing time',
        { status: 'PROCESSED', observed_balance: '75.00' },
      ],
      [
        'processed without the observed balance',
        { status: 'PROCESSED', processed_at: new Date() },
      ],
      ['pending with a processing time', { processed_at: new Date() }],
    ])('refuses a transaction %s', async (_description, overrides) => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();

        const error = await databaseError(
          session.insertTransaction(wallet.id, overrides),
        );

        expect(error.constraint).toBe('wager_transactions_processed_outcome');
      });
    });

    it('accepts a pending transaction that starts waiting for its reference', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();
        const refund = await session.insertTransaction(wallet.id, {
          kind: 'REFUND',
          reference_external_transaction_id: 'external-bet',
        });

        await session.execute(
          "UPDATE wager_transactions SET status = 'PENDING_REFERENCE' WHERE id = $1",
          [refund.id],
        );
      });
    });

    it('refuses to go back from waiting for the reference to pending', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();
        const refund = await session.insertTransaction(wallet.id, {
          kind: 'REFUND',
          reference_external_transaction_id: 'external-bet',
          status: 'PENDING_REFERENCE',
        });

        const error = await databaseError(
          session.execute(
            "UPDATE wager_transactions SET status = 'PENDING' WHERE id = $1",
            [refund.id],
          ),
        );

        expect(error.message).toContain(
          'cannot go back from PENDING_REFERENCE to PENDING',
        );
      });
    });

    it.each([
      [
        'PROCESSED',
        "status = 'REJECTED', failure_code = 'INSUFFICIENT_FUNDS', processed_at = NULL",
      ],
      ['REJECTED', "failure_code = 'AMOUNT_MISMATCH'"],
      ['FAILED', "status = 'REJECTED', failure_code = 'INSUFFICIENT_FUNDS'"],
    ])('refuses any change to a %s transaction', async (status, change) => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.openWallet('100.00');
        const transactionId =
          status === 'PROCESSED'
            ? await processedBet(session, wallet)
            : (
                await session.insertTransaction(wallet.id, {
                  status,
                  failure_code:
                    status === 'REJECTED'
                      ? 'INSUFFICIENT_FUNDS'
                      : 'PROCESSING_FAILED',
                })
              ).id;

        const error = await databaseError(
          session.execute(
            `UPDATE wager_transactions SET ${change} WHERE id = $1`,
            [transactionId],
          ),
        );

        expect(error.message).toContain(
          `is ${status} and can no longer change`,
        );
      });
    });

    it.each([
      ['amount', "amount = '30.00'"],
      ['kind', "kind = 'WIN'"],
      ['wallet', 'wallet_id = gen_random_uuid()'],
      ['payload hash', `payload_hash = '${'b'.repeat(64)}'`],
    ])(
      'refuses to change the %s sent by the provider',
      async (_description, change) => {
        await database.inRolledBackTransaction(async (session) => {
          const wallet = await session.insertWallet();
          const bet = await session.insertTransaction(wallet.id);

          const error = await databaseError(
            session.execute(
              `UPDATE wager_transactions SET ${change} WHERE id = $1`,
              [bet.id],
            ),
          );

          expect(error.message).toContain(
            'cannot change what the provider sent',
          );
        });
      },
    );
  });

  describe('reference attempts', () => {
    async function waitingRefund(session: SchemaTestSession): Promise<string> {
      const wallet = await session.insertWallet();
      const refund = await session.insertTransaction(wallet.id, {
        kind: 'REFUND',
        reference_external_transaction_id: 'external-bet',
        status: 'PENDING_REFERENCE',
      });

      return refund.id;
    }

    it('starts with no attempt and nothing scheduled', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();
        const bet = await session.insertTransaction(wallet.id);

        expect(bet.reference_attempts).toBe(0);
        expect(bet.next_reference_attempt_at).toBeNull();
      });
    });

    it('records more attempts and the next one while waiting for the reference', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const refundId = await waitingRefund(session);

        const [updated] = await session.execute(
          "UPDATE wager_transactions SET reference_attempts = 2, next_reference_attempt_at = now() + interval '4 seconds' WHERE id = $1 RETURNING reference_attempts",
          [refundId],
        );

        expect(updated?.['reference_attempts']).toBe(2);
      });
    });

    it('refuses negative attempts', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();
        const error = await databaseError(
          session.insertTransaction(wallet.id, {
            kind: 'REFUND',
            reference_external_transaction_id: 'external-bet',
            status: 'PENDING_REFERENCE',
            reference_attempts: -1,
          }),
        );

        expect(error.constraint).toBe(
          'wager_transactions_reference_attempts_not_negative',
        );
      });
    });

    it.each([
      ['attempts', { reference_attempts: 1 }],
      ['a next attempt', { next_reference_attempt_at: new Date() }],
    ])(
      'refuses %s on a transaction without reference',
      async (_description, fields) => {
        await database.inRolledBackTransaction(async (session) => {
          const wallet = await session.insertWallet();
          const error = await databaseError(
            session.insertTransaction(wallet.id, {
              status: 'PENDING_REFERENCE',
              ...fields,
            }),
          );

          expect(error.constraint).toBe(
            'wager_transactions_reference_attempts_only_with_reference',
          );
        });
      },
    );

    it('refuses a next attempt once the transaction is no longer waiting', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const refundId = await waitingRefund(session);

        const error = await databaseError(
          session.execute(
            "UPDATE wager_transactions SET status = 'REJECTED', failure_code = 'REFERENCE_NOT_FOUND', next_reference_attempt_at = now() WHERE id = $1",
            [refundId],
          ),
        );

        expect(error.constraint).toBe(
          'wager_transactions_next_reference_attempt_only_while_pending',
        );
      });
    });

    it('accepts the rejection that ends the attempts and clears the schedule', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const refundId = await waitingRefund(session);

        const [updated] = await session.execute(
          "UPDATE wager_transactions SET status = 'REJECTED', failure_code = 'REFERENCE_NOT_FOUND', reference_attempts = 10, next_reference_attempt_at = NULL WHERE id = $1 RETURNING status",
          [refundId],
        );

        expect(updated?.['status']).toBe('REJECTED');
      });
    });

    it('refuses to lose attempts', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const refundId = await waitingRefund(session);

        await session.execute(
          'UPDATE wager_transactions SET reference_attempts = 3 WHERE id = $1',
          [refundId],
        );

        const error = await databaseError(
          session.execute(
            'UPDATE wager_transactions SET reference_attempts = 2 WHERE id = $1',
            [refundId],
          ),
        );

        expect(error.message).toContain('cannot lose reference attempts');
      });
    });

    it('still refuses to change a finished transaction', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const refundId = await waitingRefund(session);

        await session.execute(
          "UPDATE wager_transactions SET status = 'REJECTED', failure_code = 'REFERENCE_NOT_FOUND' WHERE id = $1",
          [refundId],
        );

        const error = await databaseError(
          session.execute(
            'UPDATE wager_transactions SET reference_attempts = 11 WHERE id = $1',
            [refundId],
          ),
        );

        expect(error.message).toContain('can no longer change');
      });
    });
  });

  describe('ledger consistency', () => {
    it('refuses a processed bet without its ledger entry', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();

        await session.insertTransaction(wallet.id, processedFields);

        const error = await databaseError(session.checkDeferredConstraints());

        expect(error.message).toContain('its ledger entry does not match');
      });
    });

    it('accepts a processed loss without a ledger entry', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();

        await session.insertTransaction(wallet.id, {
          kind: 'LOSS',
          ...processedFields,
        });

        await session.checkDeferredConstraints();
      });
    });
  });

  describe('removal', () => {
    it('refuses to delete a transaction', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const wallet = await session.insertWallet();
        const bet = await session.insertTransaction(wallet.id);

        const error = await databaseError(
          session.execute('DELETE FROM wager_transactions WHERE id = $1', [
            bet.id,
          ]),
        );

        expect(error.message).toContain('wager transactions are never deleted');
      });
    });

    it('refuses to truncate the transactions', async () => {
      await database.inRolledBackTransaction(async (session) => {
        const error = await databaseError(
          session.execute('TRUNCATE wager_transactions CASCADE'),
        );

        expect(error.message).toContain('are never');
      });
    });
  });
});
