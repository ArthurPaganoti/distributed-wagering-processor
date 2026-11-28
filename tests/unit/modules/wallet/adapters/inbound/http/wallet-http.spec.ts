import { describe, expect, it } from 'bun:test';
import {
  ledgerQuerySchema,
  maximumLedgerPageSize,
  walletParametersSchema,
} from '../../../../../../../src/modules/wallet/adapters/inbound/http/dto/wallet.requests.js';
import {
  decodeLedgerCursor,
  encodeLedgerCursor,
} from '../../../../../../../src/modules/wallet/adapters/inbound/http/ledger-cursor.js';
import {
  toLedgerEntryResponse,
  toWalletReconciliationResponse,
  toWalletResponse,
} from '../../../../../../../src/modules/wallet/adapters/inbound/http/mappers/wallet.mapper.js';
import { WalletLedgerEntry } from '../../../../../../../src/modules/wallet/domain/entities/wallet-ledger-entry.js';
import { Wallet } from '../../../../../../../src/modules/wallet/domain/entities/wallet.js';
import { LedgerDirection } from '../../../../../../../src/modules/wallet/domain/value-objects/ledger-direction.js';
import { WalletReconciliation } from '../../../../../../../src/modules/wallet/domain/value-objects/wallet-reconciliation.js';
import { InvalidRequestError } from '../../../../../../../src/shared/adapters/inbound/http/validation/invalid-request.error.js';
import { Money } from '../../../../../../../src/shared/domain/money/money.js';

function brl(amount: string): Money {
  return Money.from({ amount, currency: 'BRL' });
}

function cursorFailure(cursor: string): InvalidRequestError {
  try {
    decodeLedgerCursor(cursor);
  } catch (error) {
    return error as InvalidRequestError;
  }

  throw new Error('Expected the cursor to be refused');
}

describe('ledger cursor', () => {
  it('reads back the version it was made from', () => {
    expect(decodeLedgerCursor(encodeLedgerCursor(42))).toBe(42);
  });

  it('is opaque text that is safe in a url', () => {
    const cursor = encodeLedgerCursor(42);

    expect(cursor).not.toContain('42');
    expect(encodeURIComponent(cursor)).toBe(cursor);
  });

  it.each([
    ['text that is not a cursor', 'not-a-cursor'],
    [
      'a cursor of something else',
      Buffer.from('{"page":2}').toString('base64url'),
    ],
    [
      'a cursor with a version that is not a number',
      Buffer.from('{"afterWalletVersion":"2"}').toString('base64url'),
    ],
    [
      'a cursor with version zero',
      Buffer.from('{"afterWalletVersion":0}').toString('base64url'),
    ],
    [
      'a cursor with a fractional version',
      Buffer.from('{"afterWalletVersion":1.5}').toString('base64url'),
    ],
    ['a cursor that is null', Buffer.from('null').toString('base64url')],
    ['a cursor written another way', `${encodeLedgerCursor(42)}==`],
  ])('refuses %s', (_description, cursor) => {
    const error = cursorFailure(cursor);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect(error.code).toBe('INVALID_CURSOR');
    expect(error.details).toEqual([
      { field: 'cursor', message: 'Unknown cursor' },
    ]);
  });
});

describe('wallet requests', () => {
  it('accepts a uuid as the wallet id', () => {
    expect(
      walletParametersSchema.safeParse({
        walletId: '0192f291-27dd-7d3f-8071-5f8685deef37',
      }).success,
    ).toBe(true);
  });

  it('refuses a wallet id that is not a uuid', () => {
    expect(walletParametersSchema.safeParse({ walletId: 'abc' }).success).toBe(
      false,
    );
  });

  it('reads the page size as a number', () => {
    expect(ledgerQuerySchema.parse({ limit: '10' })).toEqual({ limit: 10 });
  });

  it('accepts a query without a cursor or a page size', () => {
    expect(ledgerQuerySchema.parse({})).toEqual({});
  });

  it('accepts the largest page size', () => {
    expect(
      ledgerQuerySchema.parse({ limit: String(maximumLedgerPageSize) }).limit,
    ).toBe(maximumLedgerPageSize);
  });

  it.each([
    ['zero', '0'],
    ['a negative size', '-1'],
    ['a size above the maximum', String(maximumLedgerPageSize + 1)],
    ['a fraction', '1.5'],
    ['scientific notation', '1e1'],
    ['a size with spaces', ' 5'],
    ['a size with a leading zero', '05'],
    ['letters', 'ten'],
  ])('refuses %s as the page size', (_description, limit) => {
    expect(ledgerQuerySchema.safeParse({ limit }).success).toBe(false);
  });

  it('refuses an empty cursor and unknown parameters', () => {
    expect(ledgerQuerySchema.safeParse({ cursor: '' }).success).toBe(false);
    expect(ledgerQuerySchema.safeParse({ page: '2' }).success).toBe(false);
  });
});

describe('wallet responses', () => {
  const now = new Date('2026-11-28T10:00:00.000Z');

  it('describes the wallet as the challenge shows it', () => {
    const { wallet } = Wallet.open({
      id: 'wallet-1',
      playerId: 'player-1',
      initialBalance: brl('1000'),
      openedAt: now,
      openingMovement: { ledgerEntryId: 'entry-1', transactionId: 'opening-1' },
    });

    expect(toWalletResponse(wallet)).toEqual({
      id: 'wallet-1',
      playerId: 'player-1',
      balance: { amount: '1000.00', currency: 'BRL' },
      version: 1,
    });
  });

  it('describes a ledger entry with exact amounts and an iso date', () => {
    const entry = WalletLedgerEntry.create({
      id: 'entry-2',
      walletId: 'wallet-1',
      transactionId: 'transaction-2',
      direction: LedgerDirection.Debit,
      money: brl('25'),
      balanceBefore: brl('1000'),
      balanceAfter: brl('975'),
      walletVersion: 2,
      createdAt: now,
    });

    expect(toLedgerEntryResponse(entry)).toEqual({
      id: 'entry-2',
      transactionId: 'transaction-2',
      direction: 'DEBIT',
      money: { amount: '25.00', currency: 'BRL' },
      balanceBefore: { amount: '1000.00', currency: 'BRL' },
      balanceAfter: { amount: '975.00', currency: 'BRL' },
      walletVersion: 2,
      createdAt: '2026-11-28T10:00:00.000Z',
    });
  });
});

describe('wallet reconciliation response', () => {
  it('describes the reconciliation exactly as the challenge shows it', () => {
    const reconciliation = WalletReconciliation.of({
      walletId: '0192f291-27dd-7d3f-8071-5f8685deef37',
      storedBalance: brl('975.00'),
      calculatedBalance: brl('975.00'),
      checkedEntries: 42,
    });

    expect(toWalletReconciliationResponse(reconciliation)).toEqual({
      walletId: '0192f291-27dd-7d3f-8071-5f8685deef37',
      storedBalance: { amount: '975.00', currency: 'BRL' },
      calculatedBalance: { amount: '975.00', currency: 'BRL' },
      difference: { amount: '0.00', currency: 'BRL' },
      consistent: true,
      checkedEntries: 42,
    });
  });

  it('signals a divergence with the signed difference', () => {
    const reconciliation = WalletReconciliation.of({
      walletId: 'wallet-1',
      storedBalance: brl('90.00'),
      calculatedBalance: brl('100.00'),
      checkedEntries: 2,
    });

    expect(toWalletReconciliationResponse(reconciliation)).toMatchObject({
      difference: { amount: '-10.00', currency: 'BRL' },
      consistent: false,
    });
  });
});
