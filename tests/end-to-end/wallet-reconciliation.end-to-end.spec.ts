import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { SQL } from 'bun';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import request from 'supertest';
import { RootModule } from '../../src/composition/root.module.js';
import { migrateTestDatabase } from '../support/migrated-test-database.js';
import {
  applyTestEnvironment,
  testEnvironment,
} from '../support/test-environment.js';

let application: INestApplication;
let database: SQL;

beforeAll(async () => {
  applyTestEnvironment();
  await migrateTestDatabase();

  const testingModule = await Test.createTestingModule({
    imports: [RootModule],
  }).compile();

  application = await testingModule
    .createNestApplication({ logger: false })
    .init();
  database = new SQL({
    hostname: testEnvironment.POSTGRES_HOST,
    port: Number(testEnvironment.POSTGRES_PORT),
    username: testEnvironment.POSTGRES_USER,
    password: testEnvironment.POSTGRES_PASSWORD,
    database: testEnvironment.POSTGRES_DB,
  });
});

afterAll(async () => {
  await database.close();
  await application.close();
});

async function openWallet(amount: string): Promise<string> {
  const answer = await request(application.getHttpServer())
    .post('/wallets')
    .send({
      playerId: `player-${crypto.randomUUID()}`,
      initialBalance: { amount, currency: 'BRL' },
    })
    .expect(201);

  return String(answer.body.id);
}

async function storeBalanceBehindTheLedger(
  walletId: string,
  balance: string,
): Promise<void> {
  await database.begin(async (transaction) => {
    await transaction.unsafe('SET LOCAL session_replication_role = replica');
    await transaction.unsafe(
      'UPDATE wallets SET balance = $1::numeric WHERE id = $2::uuid',
      [balance, walletId],
    );
  });
}

function divergenceCountIn(metrics: string): number {
  const line = metrics
    .split('\n')
    .find((metric) =>
      metric.startsWith('wallet_reconciliation_divergences_total '),
    );

  return Number(line?.split(' ')[1]);
}

describe('Wallet reconciliation over HTTP', () => {
  it('answers 200 with exactly the fields of the challenge for a consistent wallet', async () => {
    const walletId = await openWallet('975.00');

    const answer = await request(application.getHttpServer())
      .post(`/wallets/${walletId}/reconciliation`)
      .expect(200);

    expect(answer.body).toEqual({
      walletId,
      storedBalance: { amount: '975.00', currency: 'BRL' },
      calculatedBalance: { amount: '975.00', currency: 'BRL' },
      difference: { amount: '0.00', currency: 'BRL' },
      consistent: true,
      checkedEntries: 1,
    });
  });

  it('signals a divergence in the response and in the metrics, and fixes nothing', async () => {
    const walletId = await openWallet('100.00');
    const metricsBefore = await request(application.getHttpServer())
      .get('/metrics')
      .expect(200);

    await storeBalanceBehindTheLedger(walletId, '80.00');

    const answer = await request(application.getHttpServer())
      .post(`/wallets/${walletId}/reconciliation`)
      .expect(200);
    const metricsAfter = await request(application.getHttpServer())
      .get('/metrics')
      .expect(200);
    const wallet = await request(application.getHttpServer())
      .get(`/wallets/${walletId}`)
      .expect(200);

    expect(answer.body).toMatchObject({
      storedBalance: { amount: '80.00', currency: 'BRL' },
      calculatedBalance: { amount: '100.00', currency: 'BRL' },
      difference: { amount: '-20.00', currency: 'BRL' },
      consistent: false,
    });
    expect(
      divergenceCountIn(metricsAfter.text) -
        divergenceCountIn(metricsBefore.text),
    ).toBe(1);
    expect(wallet.body.balance).toEqual({ amount: '80.00', currency: 'BRL' });

    await storeBalanceBehindTheLedger(walletId, '100.00');
  });

  it('answers 404 for a wallet that does not exist and 400 for an id that is not a uuid', async () => {
    const missing = await request(application.getHttpServer())
      .post(`/wallets/${crypto.randomUUID()}/reconciliation`)
      .expect(404);
    const invalid = await request(application.getHttpServer())
      .post('/wallets/not-a-uuid/reconciliation')
      .expect(400);

    expect(missing.body.code).toBe('WALLET_NOT_FOUND');
    expect(invalid.body.code).toBe('INVALID_REQUEST');
  });

  it('serves the metrics in the prometheus text format', async () => {
    const answer = await request(application.getHttpServer())
      .get('/metrics')
      .expect(200);

    expect(answer.headers['content-type']).toStartWith('text/plain');
    expect(answer.text).toContain(
      '# TYPE wallet_reconciliations_total counter',
    );
    expect(answer.text).toContain(
      '# TYPE wallet_reconciliation_divergences_total counter',
    );
  });
});
