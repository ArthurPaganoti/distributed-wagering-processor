import 'reflect-metadata';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { RootModule } from './composition/root.module.js';
import { createOpenApiDocument } from './shared/adapters/inbound/http/openapi/openapi-document.js';

const exportedOpenApiDocumentPath = 'docs/swagger/openapi.json';
const jsonIndentation = 2;

async function exportOpenApiDocument() {
  const application = await NestFactory.create(RootModule, { logger: false });
  const document = createOpenApiDocument(application);
  const documentJson = JSON.stringify(document, null, jsonIndentation);

  mkdirSync(dirname(exportedOpenApiDocumentPath), { recursive: true });
  writeFileSync(exportedOpenApiDocumentPath, `${documentJson}\n`);

  await application.close();
}

await exportOpenApiDocument();
