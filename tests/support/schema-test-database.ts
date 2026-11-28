import { SQL } from 'bun';
import { testEnvironment } from './test-environment.js';

type Row = Record<string, unknown>;

type ReservedConnection = Awaited<ReturnType<SQL['reserve']>>;

export interface WalletRow {
  readonly id: string;
  readonly player_id: string;
  readonly currency: string;
  readonly balance: string;
  readonly version: number;
}

export interface TransactionRow {
  readonly id: string;
  readonly wallet_id: string;
  readonly kind: string;
  readonly amount: string;
  readonly status: string;
  readonly reference_attempts: number;
  readonly next_reference_attempt_at: Date | null;
}

export interface LedgerEntryRow {
  readonly id: string;
  readonly wallet_id: string;
  readonly transaction_id: string;
  readonly wallet_version: number;
  readonly balance_after: string;
}

export const validPayloadHash = 'a'.repeat(64);

function placeholders(count: number): string {
  return Array.from(
    { length: count },
    (_value, index) => `$${String(index + 1)}`,
  ).join(', ');
}

export class SchemaTestSession {
  constructor(private readonly connection: ReservedConnection) {}

  async execute(query: string, parameters: unknown[] = []): Promise<Row[]> {
    return (await this.connection.unsafe(query, parameters)) as Row[];
  }

  async checkDeferredConstraints(): Promise<void> {
    await this.execute('SET CONSTRAINTS ALL IMMEDIATE');
  }

  async insert<Result extends Row>(
    table: string,
    values: Row,
  ): Promise<Result> {
    const columns = Object.keys(values);
    const rows = await this.execute(
      `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders(columns.length)}) RETURNING *`,
      Object.values(values),
    );

    return rows[0] as Result;
  }

  async insertWallet(overrides: Row = {}): Promise<WalletRow> {
    return this.insert<WalletRow & Row>('wallets', {
      id: crypto.randomUUID(),
      player_id: `player-${crypto.randomUUID()}`,
      currency: 'BRL',
      balance: '0.00',
      version: 1,
      created_at: new Date(),
      updated_at: new Date(),
      ...overrides,
    });
  }

  async insertTransaction(
    walletId: string,
    overrides: Row = {},
  ): Promise<TransactionRow> {
    const externalTransactionId = `external-${crypto.randomUUID()}`;

    return this.insert<TransactionRow & Row>('wager_transactions', {
      id: crypto.randomUUID(),
      provider_id: 'provider-a',
      external_transaction_id: externalTransactionId,
      idempotency_key: `provider-a:${externalTransactionId}`,
      payload_hash: validPayloadHash,
      wallet_id: walletId,
      player_id: 'player-1',
      round_id: 'round-1',
      game_id: 'game-1',
      kind: 'BET',
      amount: '25.00',
      currency: 'BRL',
      status: 'PENDING',
      created_at: new Date(),
      ...overrides,
    });
  }

  async insertLedgerEntry(values: Row): Promise<LedgerEntryRow> {
    return this.insert<LedgerEntryRow & Row>('wallet_ledger_entries', {
      id: crypto.randomUUID(),
      currency: 'BRL',
      created_at: new Date(),
      ...values,
    });
  }

  async openWallet(initialBalance: string): Promise<WalletRow> {
    const wallet = await this.insertWallet({ balance: initialBalance });
    const opening = await this.insertTransaction(wallet.id, {
      provider_id: 'internal',
      external_transaction_id: `opening:${wallet.id}`,
      idempotency_key: `opening:${wallet.id}`,
      kind: 'OPENING',
      amount: initialBalance,
      status: 'PROCESSED',
      observed_balance: initialBalance,
      processed_at: new Date(),
    });

    await this.insertLedgerEntry({
      wallet_id: wallet.id,
      transaction_id: opening.id,
      direction: 'CREDIT',
      amount: initialBalance,
      balance_before: '0.00',
      balance_after: initialBalance,
      wallet_version: 1,
    });

    return wallet;
  }

  async moveBalance(
    wallet: WalletRow,
    movement: {
      readonly kind: string;
      readonly direction: 'DEBIT' | 'CREDIT';
      readonly amount: string;
      readonly balanceBefore: string;
      readonly balanceAfter: string;
      readonly walletVersion: number;
      readonly transaction?: Row;
    },
  ): Promise<{ transaction: TransactionRow; entry: LedgerEntryRow }> {
    const transaction = await this.insertTransaction(wallet.id, {
      kind: movement.kind,
      amount: movement.amount,
      status: 'PROCESSED',
      observed_balance: movement.balanceAfter,
      processed_at: new Date(),
      ...movement.transaction,
    });
    const entry = await this.insertLedgerEntry({
      wallet_id: wallet.id,
      transaction_id: transaction.id,
      direction: movement.direction,
      amount: movement.amount,
      balance_before: movement.balanceBefore,
      balance_after: movement.balanceAfter,
      wallet_version: movement.walletVersion,
    });

    await this.execute(
      'UPDATE wallets SET balance = $1, version = $2, updated_at = now() WHERE id = $3',
      [movement.balanceAfter, movement.walletVersion, wallet.id],
    );

    return { transaction, entry };
  }
}

export class SchemaTestDatabase {
  private constructor(private readonly client: SQL) {}

  static connect(): SchemaTestDatabase {
    return new SchemaTestDatabase(
      new SQL({
        hostname: testEnvironment.POSTGRES_HOST,
        port: Number(testEnvironment.POSTGRES_PORT),
        username: testEnvironment.POSTGRES_USER,
        password: testEnvironment.POSTGRES_PASSWORD,
        database: testEnvironment.POSTGRES_DB,
      }),
    );
  }

  async inRolledBackTransaction(
    work: (session: SchemaTestSession) => Promise<void>,
  ): Promise<void> {
    const connection = await this.client.reserve();

    try {
      await connection.unsafe('BEGIN');
      await work(new SchemaTestSession(connection));
    } finally {
      await connection.unsafe('ROLLBACK');
      await connection.release();
    }
  }

  async close(): Promise<void> {
    await this.client.close();
  }
}

export async function databaseError(
  action: Promise<unknown>,
): Promise<Error & { constraint?: string }> {
  try {
    await action;
  } catch (error) {
    return error as Error & { constraint?: string };
  }

  throw new Error('Expected the database to refuse the statement');
}
