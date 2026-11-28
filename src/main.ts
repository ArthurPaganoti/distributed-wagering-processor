import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ApplicationConfiguration } from '../infrastructure/configuration/application/application-configuration.js';
import { serveOpenApiDocument } from './core/presentation/http/openapi/openapi-document.js';
import { RootModule } from './root.module.js';

async function bootstrap() {
  const application = await NestFactory.create(RootModule);

  application.enableShutdownHooks();
  serveOpenApiDocument(application);

  const configuration = application.get(ApplicationConfiguration);

  await application.listen(configuration.http.port);
}

await bootstrap();
