import { readFileSync } from 'node:fs';
import type { INestApplication } from '@nestjs/common';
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
import {
  createOpenApiDocument,
  serveOpenApiDocument,
} from '../../src/shared/adapters/inbound/http/openapi/openapi-document.js';
import { createTestObjectRelationalMapper } from '../support/test-database.js';
import {
  applyTestEnvironment,
  testEnvironment,
} from '../support/test-environment.js';

const exportedDocumentPath = 'docs/swagger/openapi.json';

interface DocumentedOperation {
  summary?: string;
  description?: string;
  responses?: Record<string, { description?: string }>;
}

function readExportedDocument(): string {
  return readFileSync(exportedDocumentPath, 'utf8');
}

describe('OpenAPI documentation', () => {
  let application: INestApplication;

  beforeAll(async () => {
    const objectRelationalMapper = await createTestObjectRelationalMapper();

    await objectRelationalMapper.close(true);
  });

  beforeEach(async () => {
    applyTestEnvironment();

    const testingModule = await Test.createTestingModule({
      imports: [RootModule],
    }).compile();

    application = testingModule.createNestApplication({ logger: false });
    serveOpenApiDocument(application);
    await application.init();
  });

  afterEach(async () => {
    await application.close();
  });

  it('serves the swagger page at /docs', async () => {
    const response = await request(application.getHttpServer())
      .get('/docs')
      .expect(200);

    expect(response.text).toContain('swagger-ui');
  });

  it('serves the document as json at /docs-json', async () => {
    const response = await request(application.getHttpServer())
      .get('/docs-json')
      .expect(200);

    expect(response.body.info.title).toBe('Distributed Wagering Processor');
    expect(Object.keys(response.body.paths).sort()).toEqual([
      '/health/live',
      '/health/ready',
      '/metrics',
      '/providers/{providerId}/wagering/transactions/{externalTransactionId}',
      '/wagering/transactions',
      '/wagering/transactions/{transactionId}',
      '/wallets',
      '/wallets/{walletId}',
      '/wallets/{walletId}/ledger',
      '/wallets/{walletId}/reconciliation',
    ]);
  });

  it('documents both outcomes of the readiness endpoint', () => {
    const document = createOpenApiDocument(application);

    expect(
      Object.keys(document.paths['/health/ready']?.get?.responses ?? {}),
    ).toEqual(['200', '503']);
  });

  it('documents a different status for each outcome of a submission', () => {
    const document = createOpenApiDocument(application);

    expect(
      Object.keys(
        document.paths['/wagering/transactions']?.post?.responses ?? {},
      ).sort(),
    ).toEqual(['200', '202', '400', '403', '404', '409', '422', '503']);
  });

  it('documents every route with a summary, a description and a description for each response', () => {
    const document = createOpenApiDocument(application);
    const undocumented: string[] = [];

    for (const [path, pathItem] of Object.entries(document.paths)) {
      for (const [method, operation] of Object.entries(
        pathItem as Record<string, DocumentedOperation>,
      )) {
        const route = `${method.toUpperCase()} ${path}`;

        if (!operation.summary) undocumented.push(`${route} summary`);

        if (!operation.description) undocumented.push(`${route} description`);

        for (const [statusCode, response] of Object.entries(
          operation.responses ?? {},
        )) {
          if (!response.description) {
            undocumented.push(`${route} ${statusCode} description`);
          }
        }
      }
    }

    expect(undocumented).toEqual([]);
  });

  it('keeps the exported document in docs/swagger up to date', () => {
    const document = createOpenApiDocument(application);

    expect(JSON.parse(readExportedDocument())).toEqual(
      JSON.parse(JSON.stringify(document)),
    );
  });

  it('exports the same document again with the openapi export script', async () => {
    const before = readExportedDocument();

    const exportProcess = Bun.spawn(['bun', 'run', 'openapi:export'], {
      env: { ...process.env, ...testEnvironment },
      stdout: 'ignore',
      stderr: 'pipe',
    });
    const exitCode = await exportProcess.exited;

    expect(exitCode).toBe(0);
    expect(readExportedDocument()).toBe(before);
  }, 30000);
});
