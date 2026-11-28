import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { authenticatedProviderIdOf } from '../../../../../shared/adapters/inbound/http/authentication/authenticated-provider-id-of.js';
import type { AuthenticatedRequest } from '../../../../../shared/adapters/inbound/http/authentication/authentication.guard.js';
import { RequiredScopes } from '../../../../../shared/adapters/inbound/http/authentication/required-scopes.decorator.js';
import {
  type CorrelatedRequest,
  correlationIdOf,
} from '../../../../../shared/adapters/inbound/http/correlation/correlation-id.middleware.js';
import { ErrorResponse } from '../../../../../shared/adapters/inbound/http/errors/error.response.js';
import { moneyFromRequest } from '../../../../../shared/adapters/inbound/http/money/money.schema.js';
import { openApiSchemaOf } from '../../../../../shared/adapters/inbound/http/openapi/openapi-schema-of.js';
import { ProtectedRouteDocumentation } from '../../../../../shared/adapters/inbound/http/openapi/protected-route-documentation.js';
import { parseRequest } from '../../../../../shared/adapters/inbound/http/validation/parse-request.js';
import { GetWagerTransactionUseCase } from '../../../application/use-cases/get-wager-transaction/get-wager-transaction.use-case.js';
import { SubmitWagerTransactionUseCase } from '../../../application/use-cases/submit-wager-transaction/submit-wager-transaction.use-case.js';
import {
  idempotencyKeyHeader,
  idempotencyKeyOf,
  submitWagerTransactionBodySchema,
  transactionParametersSchema,
} from './dto/wager-transaction.requests.js';
import {
  SubmitWagerTransactionResponse,
  WagerTransactionResponse,
} from './dto/wager-transaction.responses.js';
import {
  httpStatusByTransactionStatus,
  toSubmitWagerTransactionResponse,
  toWagerTransactionResponse,
} from './mappers/wager-transaction.mapper.js';

type WageringRequest = AuthenticatedRequest & CorrelatedRequest;

@ApiTags('wagering')
@ProtectedRouteDocumentation()
@Controller('wagering/transactions')
export class WagerTransactionsController {
  constructor(
    private readonly submitWagerTransaction: SubmitWagerTransactionUseCase,
    private readonly getWagerTransaction: GetWagerTransactionUseCase,
  ) {}

  @Post()
  @RequiredScopes('wagering:write')
  @ApiOperation({
    summary: 'Submete uma transação de aposta',
    description:
      'Aplica a operação do provedor numa única transação SQL: trava a wallet, registra a idempotency key, aplica as regras e grava o saldo, o ledger e os eventos. Um pedido igual a um já processado devolve o resultado original, com idempotentReplay true. O status HTTP diz o que aconteceu, sem precisar ler a mensagem.',
  })
  @ApiHeader({
    name: idempotencyKeyHeader,
    required: true,
    description:
      'Chave de idempotência, única por provedor. O recomendado é {providerId}:{externalTransactionId}',
    example: 'provider-a:transaction-123',
  })
  @ApiBody({ schema: openApiSchemaOf(submitWagerTransactionBodySchema) })
  @ApiOkResponse({
    description:
      'Processada (PROCESSED). Também é a resposta de um replay de uma transação processada',
    type: SubmitWagerTransactionResponse,
  })
  @ApiAcceptedResponse({
    description:
      'Aceita, esperando a transação referenciada chegar (PENDING_REFERENCE). Não precisa reenviar: um worker tenta de novo',
    type: SubmitWagerTransactionResponse,
  })
  @ApiUnprocessableEntityResponse({
    description:
      'Rejeitada por regra de negócio (REJECTED), com o failureCode no corpo. A rejeição fica gravada, e reenviar devolve a mesma resposta. Também responde AMOUNT_OUT_OF_RANGE, sem gravar nada, quando o crédito passaria do maior saldo possível',
    type: SubmitWagerTransactionResponse,
  })
  @ApiBadRequestResponse({
    description:
      'Pedido inválido: header Idempotency-Key ausente (IDEMPOTENCY_KEY_REQUIRED), corpo fora do formato (INVALID_REQUEST), valor ou moeda inválidos (INVALID_AMOUNT, INVALID_CURRENCY) ou referência fora da regra do tipo (REFERENCE_REQUIRED, REFERENCE_NOT_ALLOWED, INVALID_TRANSACTION_AMOUNT). Nada é gravado; corrija antes de reenviar',
    type: ErrorResponse,
  })
  @ApiForbiddenResponse({
    description:
      'O provedor do corpo não é o provedor autenticado (AUTH_PROVIDER_MISMATCH)',
    type: ErrorResponse,
  })
  @ApiNotFoundResponse({
    description: 'A wallet não existe (WALLET_NOT_FOUND). Nada é gravado',
    type: ErrorResponse,
  })
  @ApiConflictResponse({
    description:
      'A idempotency key já foi usada com outro payload (IDEMPOTENCY_KEY_CONFLICT) ou o externalTransactionId já foi enviado com outra chave (EXTERNAL_TRANSACTION_CONFLICT). Não é replay',
    type: ErrorResponse,
  })
  async submit(
    @Headers(idempotencyKeyHeader)
    idempotencyKeyHeaderValue: string | undefined,
    @Body() body: unknown,
    @Req() request: WageringRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<SubmitWagerTransactionResponse> {
    const idempotencyKey = idempotencyKeyOf(idempotencyKeyHeaderValue);
    const payload = parseRequest(
      submitWagerTransactionBodySchema,
      body,
      'body',
    );

    const result = await this.submitWagerTransaction.execute({
      ...payload,
      idempotencyKey,
      money: moneyFromRequest(payload.money),
      referenceExternalTransactionId: payload.referenceExternalTransactionId,
      authenticatedProviderId: authenticatedProviderIdOf(request),
      correlationId: correlationIdOf(request),
      causationId: undefined,
    });

    response.status(httpStatusByTransactionStatus[result.status]);

    return toSubmitWagerTransactionResponse(result);
  }

  @Get(':transactionId')
  @RequiredScopes('wagering:read')
  @ApiOperation({
    summary: 'Consulta uma transação pelo id interno',
    description:
      'Devolve a transação com o estado atual. Com a autenticação ligada, uma transação de outro provedor responde 404, para não revelar que o id existe.',
  })
  @ApiParam({ name: 'transactionId', description: 'Id interno, em UUID' })
  @ApiOkResponse({ description: 'A transação', type: WagerTransactionResponse })
  @ApiBadRequestResponse({
    description: 'O id não é um UUID (INVALID_REQUEST)',
    type: ErrorResponse,
  })
  @ApiNotFoundResponse({
    description: 'A transação não existe (TRANSACTION_NOT_FOUND)',
    type: ErrorResponse,
  })
  async find(
    @Param() parameters: unknown,
    @Req() request: WageringRequest,
  ): Promise<WagerTransactionResponse> {
    const { transactionId } = parseRequest(
      transactionParametersSchema,
      parameters,
      'path',
    );

    const transaction = await this.getWagerTransaction.execute({
      transactionId,
      authenticatedProviderId: authenticatedProviderIdOf(request),
    });

    return toWagerTransactionResponse(transaction);
  }
}
