import { Controller, Get, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'bun:test';
import request from 'supertest';
import { RootModule } from '../../src/composition/root.module.js';
import { Public } from '../../src/shared/adapters/inbound/http/authentication/public.decorator.js';
import { RequiredScopes } from '../../src/shared/adapters/inbound/http/authentication/required-scopes.decorator.js';
import {
  type CallerIdentity,
  ProviderIdentityPort,
} from '../../src/shared/application/ports/provider-identity.port.js';
import { createTestObjectRelationalMapper } from '../support/test-database.js';
import { applyTestEnvironment } from '../support/test-environment.js';

@Controller('authentication-probe')
class AuthenticationProbeController {
  @Public()
  @Get('public')
  publicRoute(): { reached: boolean } {
    return { reached: true };
  }

  @Get('protected')
  protectedRoute(): { reached: boolean } {
    return { reached: true };
  }

  @RequiredScopes('reconciliation:run')
  @Get('reconciliation')
  reconciliationRoute(): { reached: boolean } {
    return { reached: true };
  }
}

class RejectingProviderIdentity extends ProviderIdentityPort {
  authenticate(): Promise<CallerIdentity | undefined> {
    return Promise.resolve(undefined);
  }
}

class WalletReaderProviderIdentity extends ProviderIdentityPort {
  authenticate(): Promise<CallerIdentity | undefined> {
    return Promise.resolve({
      subject: 'service-account-backoffice',
      providerId: undefined,
      scopes: new Set(['wallets:read'] as const),
    });
  }
}

async function startApplication(
  providerIdentity?: ProviderIdentityPort,
): Promise<INestApplication> {
  const builder = Test.createTestingModule({
    imports: [RootModule],
    controllers: [AuthenticationProbeController],
  });

  if (providerIdentity) {
    builder.overrideProvider(ProviderIdentityPort).useValue(providerIdentity);
  }

  const testingModule = await builder.compile();
  const application = testingModule.createNestApplication({ logger: false });

  return application.init();
}

describe('Authentication', () => {
  let application: INestApplication | undefined;

  beforeAll(async () => {
    const objectRelationalMapper = await createTestObjectRelationalMapper();

    await objectRelationalMapper.close(true);
  });

  beforeEach(() => {
    applyTestEnvironment();
  });

  afterEach(async () => {
    await application?.close();
    application = undefined;
  });

  describe('while authentication is disabled', () => {
    it.each(['public', 'protected', 'reconciliation'])(
      'lets the %s route through without credentials',
      async (route) => {
        application = await startApplication();

        await request(application.getHttpServer())
          .get(`/authentication-probe/${route}`)
          .expect(200, { reached: true });
      },
    );
  });

  describe('when the identity provider rejects the caller', () => {
    it('keeps public routes open', async () => {
      application = await startApplication(new RejectingProviderIdentity());

      await request(application.getHttpServer())
        .get('/authentication-probe/public')
        .expect(200, { reached: true });
    });

    it('answers protected routes with unauthorized', async () => {
      application = await startApplication(new RejectingProviderIdentity());

      await request(application.getHttpServer())
        .get('/authentication-probe/protected')
        .expect(401)
        .expect((response) => {
          expect(response.body.code).toBe('AUTH_UNAUTHENTICATED');
        });
    });
  });

  describe('when the caller lacks a required scope', () => {
    it('answers with forbidden', async () => {
      application = await startApplication(new WalletReaderProviderIdentity());

      await request(application.getHttpServer())
        .get('/authentication-probe/reconciliation')
        .expect(403)
        .expect((response) => {
          expect(response.body.code).toBe('AUTH_FORBIDDEN');
        });
    });
  });
});
