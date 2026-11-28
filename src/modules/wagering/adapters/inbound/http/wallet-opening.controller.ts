import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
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
import { WalletResponse } from '../../../../wallet/adapters/inbound/http/dto/wallet.responses.js';
import { toWalletResponse } from '../../../../wallet/adapters/inbound/http/mappers/wallet.mapper.js';
import { OpenWalletUseCase } from '../../../application/use-cases/open-wallet/open-wallet.use-case.js';
import { openWalletBodySchema } from './dto/wager-transaction.requests.js';

@ApiTags('wallets')
@ProtectedRouteDocumentation()
@Controller('wallets')
export class WalletOpeningController {
  constructor(private readonly openWallet: OpenWalletUseCase) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequiredScopes('wallets:write')
  @ApiOperation({
    summary: 'Abre uma wallet',
    description:
      'Abre a wallet de um jogador numa moeda. Com saldo inicial maior que zero, grava junto, na mesma transação SQL, a transação interna OPENING e o lançamento CREDIT no ledger. Cada jogador tem no máximo uma wallet por moeda.',
  })
  @ApiBody({ schema: openApiSchemaOf(openWalletBodySchema) })
  @ApiCreatedResponse({ description: 'A wallet aberta', type: WalletResponse })
  @ApiBadRequestResponse({
    description:
      'Corpo inválido: campo faltando ou a mais (INVALID_REQUEST), valor fora do formato (INVALID_AMOUNT), moeda fora do padrão (INVALID_CURRENCY) ou saldo negativo (NEGATIVE_INITIAL_BALANCE). Não adianta reenviar igual',
    type: ErrorResponse,
  })
  @ApiConflictResponse({
    description:
      'O jogador já tem uma wallet nessa moeda (WALLET_ALREADY_EXISTS)',
    type: ErrorResponse,
  })
  async open(
    @Body() body: unknown,
    @Req() request: CorrelatedRequest,
  ): Promise<WalletResponse> {
    const { playerId, initialBalance } = parseRequest(
      openWalletBodySchema,
      body,
      'body',
    );
    const wallet = await this.openWallet.execute({
      playerId,
      initialBalance: moneyFromRequest(initialBalance),
      correlationId: correlationIdOf(request),
    });

    return toWalletResponse(wallet);
  }
}
