import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ApplicationConfiguration } from '../infrastructure/configuration/application/application-configuration.js';
import { JsonLogger } from '../infrastructure/observability/json-logger.js';
import { RootModule } from './composition/root.module.js';
import { serveOpenApiDocument } from './shared/adapters/inbound/http/openapi/openapi-document.js';

async function bootstrap() {
  const application = await NestFactory.create(RootModule, {
    bufferLogs: true,
  });

  application.useLogger(application.get(JsonLogger));
  application.enableShutdownHooks();
  serveOpenApiDocument(application);

  const configuration = application.get(ApplicationConfiguration);

  await application.listen(configuration.http.port);
}

await bootstrap();
