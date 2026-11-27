import 'reflect-metadata';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { RootModule } from './root.module.js';
import { createOpenApiDocument } from './core/presentation/http/openapi/openapi-document.js';

export const exportedOpenApiDocumentPath = 'docs/swagger/openapi.json';

async function exportOpenApiDocument() {
  const application = await NestFactory.create(RootModule, { logger: false });
  const document = createOpenApiDocument(application);
  mkdirSync(dirname(exportedOpenApiDocumentPath), { recursive: true });
  writeFileSync(
    exportedOpenApiDocumentPath,
    `${JSON.stringify(document, null, 2)}\n`,
  );
  await application.close();
}
await exportOpenApiDocument();
