import type { MikroORM } from '@mikro-orm/postgresql';
import { SQL } from 'bun';
import { MikroOrmWageringUnitOfWork } from '../../infrastructure/database/mikro-orm-wagering-unit-of-work.js';
import { SystemClock } from '../../infrastructure/system/system-clock.js';
import { TimeOrderedIdentifierGenerator } from '../../infrastructure/system/time-ordered-identifier-generator.js';
import { WagerTransactionProcessor } from '../../src/modules/wagering/application/services/wager-transaction-processor.js';
import { OpenWalletUseCase } from '../../src/modules/wagering/application/use-cases/open-wallet/open-wallet.use-case.js';
import {
  type SubmitWagerTransactionCommand,
  SubmitWagerTransactionUseCase,
} from '../../src/modules/wagering/application/use-cases/submit-wager-transaction/submit-wager-transaction.use-case.js';
import { WagerTransactionKind } from '../../src/modules/wagering/domain/value-objects/wager-transaction-kind.js';
import type { Wallet } from '../../src/modules/wallet/domain/entities/wallet.js';
import { Money } from '../../src/shared/domain/money/money.js';
import { migrateTestDatabase } from './migrated-test-database.js';
import { RecordingTelemetry } from './recording-telemetry.js';
import { createTestObjectRelationalMapper } from './test-database.js';
import { testEnvironment } from './test-environment.js';

type Row = Record<string, unknown>;

export function brl(amount: string): Money {
  return Money.from({ amount, currency: 'BRL' });
}

export interface LedgerSummary {
  readonly balance: string;
  readonly version: number;
  readonly ledgerBalance: string;
  readonly lastBalanceAfter: string | null;
  readonly entries: number;
  readonly debits: number;
  readonly credits: number;
}

export class WagerDatabaseInspector {
  constructor(private readonly client: SQL) {}

  async query<Result extends Row>(
    statement: string,
    parameters: unknown[] = [],
  ): Promise<Result[]> {
    return (await this.client.unsafe(statement, parameters)) as Result[];
  }

  async ledgerSummary(walletId: string): Promise<LedgerSummary> {
    const [summary] = await this.query<LedgerSummary & Row>(
      `SELECT
         wallet.balance::text AS balance,
         wallet.version AS version,
         COALESCE(SUM(CASE entry.direction WHEN 'CREDIT' THEN entry.amount ELSE -entry.amount END), 0)::numeric(20, 2)::text AS "ledgerBalance",
         (SELECT balance_after::text FROM wallet_ledger_entries
           WHERE wallet_id = wallet.id ORDER BY wallet_version DESC LIMIT 1) AS "lastBalanceAfter",
         COUNT(entry.id)::int AS entries,
         COUNT(entry.id) FILTER (WHERE entry.direction = 'DEBIT')::int AS debits,
         COUNT(entry.id) FILTER (WHERE entry.direction = 'CREDIT')::int AS credits
       FROM wallets wallet
       LEFT JOIN wallet_ledger_entries entry ON entry.wallet_id = wallet.id
       WHERE wallet.id = $1
       GROUP BY wallet.id`,
      [walletId],
    );

    if (summary === undefined) {
      throw new Error(`The wallet ${walletId} does not exist`);
    }

    return summary;
  }

  async transactionsOf(walletId: string): Promise<Row[]> {
    return this.query(
      'SELECT * FROM wager_transactions WHERE wallet_id = $1 ORDER BY created_at, id',
      [walletId],
    );
  }

  async transaction(transactionId: string): Promise<Row | undefined> {
    const [row] = await this.query(
      'SELECT * FROM wager_transactions WHERE id = $1',
      [transactionId],
    );

    return row;
  }

  async outboxEventTypes(aggregateId: string): Promise<string[]> {
    const rows = await this.query<{ event_type: string } & Row>(
      'SELECT event_type FROM outbox_messages WHERE aggregate_id = $1 ORDER BY occurred_at, event_type',
      [aggregateId],
    );

    return rows.map((row) => row.event_type);
  }

  async outboxMessage(eventId: string): Promise<Row | undefined> {
    const [row] = await this.query(
      'SELECT * FROM outbox_messages WHERE id = $1',
      [eventId],
    );

    return row;
  }

  async countRows(table: string): Promise<number> {
    const [row] = await this.query<{ total: number } & Row>(
      `SELECT count(*)::int AS total FROM ${table}`,
    );

    return row?.total ?? 0;
  }
}

export class WageringTestApplication {
  private constructor(
    readonly objectRelationalMapper: MikroORM,
    readonly unitOfWork: MikroOrmWageringUnitOfWork,
    readonly submitWagerTransaction: SubmitWagerTransactionUseCase,
    readonly openWallet: OpenWalletUseCase,
    readonly inspector: WagerDatabaseInspector,
    private readonly client: SQL,
  ) {}

  static async start(): Promise<WageringTestApplication> {
    await migrateTestDatabase();

    const objectRelationalMapper = await createTestObjectRelationalMapper();
    const unitOfWork = new MikroOrmWageringUnitOfWork(objectRelationalMapper);
    const clock = new SystemClock();
    const identifiers = new TimeOrderedIdentifierGenerator();
    const client = new SQL({
      hostname: testEnvironment.POSTGRES_HOST,
      port: Number(testEnvironment.POSTGRES_PORT),
      username: testEnvironment.POSTGRES_USER,
      password: testEnvironment.POSTGRES_PASSWORD,
      database: testEnvironment.POSTGRES_DB,
    });

    return new WageringTestApplication(
      objectRelationalMapper,
      unitOfWork,
      new SubmitWagerTransactionUseCase(
        unitOfWork,
        new WagerTransactionProcessor(clock, identifiers),
        clock,
        identifiers,
        new RecordingTelemetry(),
      ),
      new OpenWalletUseCase(unitOfWork, clock, identifiers),
      new WagerDatabaseInspector(client),
      client,
    );
  }

  async stop(): Promise<void> {
    await this.client.close();
    await this.objectRelationalMapper.close(true);
  }

  async openWalletWith(
    amount: string,
    playerId = `player-${crypto.randomUUID()}`,
  ): Promise<Wallet> {
    return this.openWallet.execute({
      playerId,
      initialBalance: brl(amount),
      correlationId: crypto.randomUUID(),
    });
  }

  command(
    wallet: Wallet,
    overrides: Partial<SubmitWagerTransactionCommand> = {},
  ): SubmitWagerTransactionCommand {
    const externalTransactionId =
      overrides.externalTransactionId ?? `transaction-${crypto.randomUUID()}`;
    const providerId = overrides.providerId ?? 'provider-a';

    return {
      idempotencyKey: `${providerId}:${externalTransactionId}`,
      providerId,
      externalTransactionId,
      playerId: wallet.playerId,
      walletId: wallet.id,
      roundId: 'round-1',
      gameId: 'fortune-chimp',
      kind: WagerTransactionKind.Bet,
      money: brl('25.00'),
      referenceExternalTransactionId: undefined,
      authenticatedProviderId: undefined,
      correlationId: crypto.randomUUID(),
      causationId: undefined,
      ...overrides,
    };
  }
}
