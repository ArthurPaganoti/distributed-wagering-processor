import type { INestApplication } from '@nestjs/common';
import {
  DocumentBuilder,
  type OpenAPIObject,
  SwaggerModule,
} from '@nestjs/swagger';

export const openApiDocumentPath = 'docs';

export function createOpenApiDocument(
  application: INestApplication,
): OpenAPIObject {
  const configuration = new DocumentBuilder()
    .setTitle('Distributed Wagering Processor')
    .setDescription(
      'Processa as transações de apostas enviadas pelos provedores de jogos, mantendo o saldo das wallets e o ledger consistentes.',
    )
    .setVersion('1.0.0')
    .addBearerAuth()
    .build();

  return SwaggerModule.createDocument(application, configuration);
}

export function serveOpenApiDocument(application: INestApplication): void {
  SwaggerModule.setup(
    openApiDocumentPath,
    application,
    createOpenApiDocument(application),
  );
}
