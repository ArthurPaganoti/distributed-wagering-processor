import { Controller, Get, Param, Req } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { authenticatedProviderIdOf } from '../../../../../shared/adapters/inbound/http/authentication/authenticated-provider-id-of.js';
import type { AuthenticatedRequest } from '../../../../../shared/adapters/inbound/http/authentication/authentication.guard.js';
import { RequiredScopes } from '../../../../../shared/adapters/inbound/http/authentication/required-scopes.decorator.js';
import { ErrorResponse } from '../../../../../shared/adapters/inbound/http/errors/error.response.js';
import { ProtectedRouteDocumentation } from '../../../../../shared/adapters/inbound/http/openapi/protected-route-documentation.js';
import { parseRequest } from '../../../../../shared/adapters/inbound/http/validation/parse-request.js';
import { FindProviderWagerTransactionUseCase } from '../../../application/use-cases/find-provider-wager-transaction/find-provider-wager-transaction.use-case.js';
import { providerTransactionParametersSchema } from './dto/wager-transaction.requests.js';
import { WagerTransactionResponse } from './dto/wager-transaction.responses.js';
import { toWagerTransactionResponse } from './mappers/wager-transaction.mapper.js';

@ApiTags('wagering')
@ProtectedRouteDocumentation()
@Controller('providers/:providerId/wagering/transactions')
export class ProviderWagerTransactionsController {
  constructor(
    private readonly findProviderWagerTransaction: FindProviderWagerTransactionUseCase,
  ) {}

  @Get(':externalTransactionId')
  @RequiredScopes('wagering:read')
  @ApiOperation({
    summary: 'Consulta uma transação pelo id do provedor',
    description:
      'Devolve a transação que o provedor enviou com esse externalTransactionId. Com a autenticação ligada, o provedor do caminho precisa ser o provedor autenticado.',
  })
  @ApiParam({ name: 'providerId', description: 'O provedor' })
  @ApiParam({
    name: 'externalTransactionId',
    description: 'O id da operação no provedor',
  })
  @ApiOkResponse({ description: 'A transação', type: WagerTransactionResponse })
  @ApiBadRequestResponse({
    description: 'Algum parâmetro passa do tamanho máximo (INVALID_REQUEST)',
    type: ErrorResponse,
  })
  @ApiForbiddenResponse({
    description:
      'O provedor do caminho não é o provedor autenticado (AUTH_PROVIDER_MISMATCH)',
    type: ErrorResponse,
  })
  @ApiNotFoundResponse({
    description: 'A transação não existe (TRANSACTION_NOT_FOUND)',
    type: ErrorResponse,
  })
  async find(
    @Param() parameters: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<WagerTransactionResponse> {
    const { providerId, externalTransactionId } = parseRequest(
      providerTransactionParametersSchema,
      parameters,
      'path',
    );

    const transaction = await this.findProviderWagerTransaction.execute({
      providerId,
      externalTransactionId,
      authenticatedProviderId: authenticatedProviderIdOf(request),
    });

    return toWagerTransactionResponse(transaction);
  }
}
