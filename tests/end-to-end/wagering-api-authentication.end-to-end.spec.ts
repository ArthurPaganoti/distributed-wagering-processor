import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import request from 'supertest';
import { RootModule } from '../../src/composition/root.module.js';
import {
  type AuthorizationScope,
  authorizationScopes,
  type CallerIdentity,
  ProviderIdentityPort,
} from '../../src/shared/application/ports/provider-identity.port.js';
import { migrateTestDatabase } from '../support/migrated-test-database.js';
import { applyTestEnvironment } from '../support/test-environment.js';

class FixedProviderIdentity extends ProviderIdentityPort {
  constructor(private readonly identity: CallerIdentity | undefined) {
    super();
  }

  authenticate(): Promise<CallerIdentity | undefined> {
    return Promise.resolve(this.identity);
  }
}

function providerIdentity(
  providerId: string | undefined,
  scopes: readonly AuthorizationScope[] = authorizationScopes,
): CallerIdentity {
  return {
    subject: providerId ?? 'backoffice',
    providerId,
    scopes: new Set(scopes),
  };
}

async function startApplication(
  identity: CallerIdentity | undefined,
): Promise<INestApplication> {
  const testingModule = await Test.createTestingModule({
    imports: [RootModule],
  })
    .overrideProvider(ProviderIdentityPort)
    .useValue(new FixedProviderIdentity(identity))
    .compile();

  return testingModule.createNestApplication({ logger: false }).init();
}

function transactionBody(
  walletId: string,
  playerId: string,
  providerId: string,
  externalTransactionId: string,
) {
  return {
    providerId,
    externalTransactionId,
    playerId,
    walletId,
    roundId: 'round-1',
    gameId: 'fortune-chimp',
    kind: 'BET',
    money: { amount: '10.00', currency: 'BRL' },
  };
}

describe('Wagering api with authentication turned on', () => {
  let providerA: INestApplication;
  let providerB: INestApplication;
  let unauthenticated: INestApplication;
  let walletReader: INestApplication;
  let reconciler: INestApplication;
  let walletId: string;
  const playerId = `player-${crypto.randomUUID()}`;
  let providerATransaction: { id: string; externalId: string };
  let providerBTransaction: { id: string; externalId: string };

  beforeAll(async () => {
    applyTestEnvironment();
    await migrateTestDatabase();
    providerA = await startApplication(providerIdentity('provider-a'));
    providerB = await startApplication(providerIdentity('provider-b'));
    unauthenticated = await startApplication(undefined);
    walletReader = await startApplication(
      providerIdentity(undefined, ['wallets:read']),
    );
    reconciler = await startApplication(
      providerIdentity(undefined, ['reconciliation:run']),
    );

    const opened = await request(providerA.getHttpServer())
      .post('/wallets')
      .send({ playerId, initialBalance: { amount: '100.00', currency: 'BRL' } })
      .expect(201);

    walletId = String(opened.body.id);

    for (const [application, providerId] of [
      [providerA, 'provider-a'],
      [providerB, 'provider-b'],
    ] as const) {
      const externalId = `transaction-${crypto.randomUUID()}`;
      const answer = await request(application.getHttpServer())
        .post('/wagering/transactions')
        .set('idempotency-key', `${providerId}:${externalId}`)
        .send(transactionBody(walletId, playerId, providerId, externalId))
        .expect(200);
      const created = { id: String(answer.body.transactionId), externalId };

      if (providerId === 'provider-a') {
        providerATransaction = created;
      } else {
        providerBTransaction = created;
      }
    }
  });

  afterAll(async () => {
    await Promise.all(
      [providerA, providerB, unauthenticated, walletReader, reconciler].map(
        (application) => application.close(),
      ),
    );
  });

  describe('the provider of the request', () => {
    it('refuses a transaction for another provider and stores nothing', async () => {
      const externalId = `transaction-${crypto.randomUUID()}`;

      const answer = await request(providerA.getHttpServer())
        .post('/wagering/transactions')
        .set('idempotency-key', `provider-b:${externalId}`)
        .send(transactionBody(walletId, playerId, 'provider-b', externalId))
        .expect(403);

      expect(answer.body.code).toBe('AUTH_PROVIDER_MISMATCH');
      await request(providerB.getHttpServer())
        .get(`/providers/provider-b/wagering/transactions/${externalId}`)
        .expect(404);
    });

    it('shows a provider its own transaction by the internal id', async () => {
      const answer = await request(providerA.getHttpServer())
        .get(`/wagering/transactions/${providerATransaction.id}`)
        .expect(200);

      expect(answer.body.providerId).toBe('provider-a');
    });

    it('hides the transaction of another provider as if it did not exist', async () => {
      const answer = await request(providerA.getHttpServer())
        .get(`/wagering/transactions/${providerBTransaction.id}`)
        .expect(404);

      expect(answer.body.code).toBe('TRANSACTION_NOT_FOUND');
    });

    it('shows a provider its own transaction by the external id', async () => {
      const answer = await request(providerB.getHttpServer())
        .get(
          `/providers/provider-b/wagering/transactions/${providerBTransaction.externalId}`,
        )
        .expect(200);

      expect(answer.body.id).toBe(providerBTransaction.id);
    });

    it('refuses to look into the transactions of another provider', async () => {
      const answer = await request(providerA.getHttpServer())
        .get(
          `/providers/provider-b/wagering/transactions/${providerBTransaction.externalId}`,
        )
        .expect(403);

      expect(answer.body.code).toBe('AUTH_PROVIDER_MISMATCH');
    });
  });

  describe('without credentials', () => {
    const protectedRoutes = (): [string, string][] => [
      ['post', '/wallets'],
      ['get', `/wallets/${walletId}`],
      ['get', `/wallets/${walletId}/ledger`],
      ['post', `/wallets/${walletId}/reconciliation`],
      ['post', '/wagering/transactions'],
      ['get', `/wagering/transactions/${providerATransaction.id}`],
      [
        'get',
        `/providers/provider-a/wagering/transactions/${providerATransaction.externalId}`,
      ],
    ];

    it('refuses every wallet and wagering route with 401', async () => {
      for (const [method, path] of protectedRoutes()) {
        const server = request(unauthenticated.getHttpServer());
        const answer = await (method === 'post'
          ? server.post(path).send({})
          : server.get(path));

        expect([path, answer.status]).toEqual([path, 401]);
        expect(answer.body.code).toBe('AUTH_UNAUTHENTICATED');
      }
    });

    it('keeps the health checks and the metrics open', async () => {
      await request(unauthenticated.getHttpServer())
        .get('/health/live')
        .expect(200);
      await request(unauthenticated.getHttpServer())
        .get('/metrics')
        .expect(200);
    });
  });

  describe('with only the scope to read wallets', () => {
    it('reads the wallet and its ledger', async () => {
      await request(walletReader.getHttpServer())
        .get(`/wallets/${walletId}`)
        .expect(200);
      await request(walletReader.getHttpServer())
        .get(`/wallets/${walletId}/ledger`)
        .expect(200);
    });

    it('refuses every route that needs another scope with 403', async () => {
      const server = () => request(walletReader.getHttpServer());
      const answers = [
        await server().post('/wallets').send({}),
        await server().post(`/wallets/${walletId}/reconciliation`),
        await server().post('/wagering/transactions').send({}),
        await server().get(`/wagering/transactions/${providerATransaction.id}`),
        await server().get(
          `/providers/provider-a/wagering/transactions/${providerATransaction.externalId}`,
        ),
      ];

      for (const answer of answers) {
        expect(answer.status).toBe(403);
        expect(answer.body.code).toBe('AUTH_FORBIDDEN');
      }
    });
  });

  describe('with only the scope to run reconciliations', () => {
    it('reconciles a wallet', async () => {
      const answer = await request(reconciler.getHttpServer())
        .post(`/wallets/${walletId}/reconciliation`)
        .expect(200);

      expect(answer.body.consistent).toBe(true);
    });

    it('refuses to read or move the wallet with 403', async () => {
      const server = () => request(reconciler.getHttpServer());
      const answers = [
        await server().get(`/wallets/${walletId}`),
        await server().post('/wallets').send({}),
        await server().post('/wagering/transactions').send({}),
      ];

      for (const answer of answers) {
        expect(answer.status).toBe(403);
        expect(answer.body.code).toBe('AUTH_FORBIDDEN');
      }
    });
  });
});
