import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { RequiredScopes } from '../../../../../shared/adapters/inbound/http/authentication/required-scopes.decorator.js';
import { ErrorResponse } from '../../../../../shared/adapters/inbound/http/errors/error.response.js';
import { ProtectedRouteDocumentation } from '../../../../../shared/adapters/inbound/http/openapi/protected-route-documentation.js';
import { parseRequest } from '../../../../../shared/adapters/inbound/http/validation/parse-request.js';
import { GetWalletUseCase } from '../../../application/use-cases/get-wallet/get-wallet.use-case.js';
import { ListWalletLedgerUseCase } from '../../../application/use-cases/list-wallet-ledger/list-wallet-ledger.use-case.js';
import { ReconcileWalletUseCase } from '../../../application/use-cases/reconcile-wallet/reconcile-wallet.use-case.js';
import {
  defaultLedgerPageSize,
  ledgerQuerySchema,
  maximumLedgerPageSize,
  walletParametersSchema,
} from './dto/wallet.requests.js';
import {
  LedgerPageResponse,
  WalletReconciliationResponse,
  WalletResponse,
} from './dto/wallet.responses.js';
import { decodeLedgerCursor, encodeLedgerCursor } from './ledger-cursor.js';
import {
  toLedgerEntryResponse,
  toWalletReconciliationResponse,
  toWalletResponse,
} from './mappers/wallet.mapper.js';

@ApiTags('wallets')
@ProtectedRouteDocumentation()
@Controller('wallets')
export class WalletsController {
  constructor(
    private readonly getWallet: GetWalletUseCase,
    private readonly listWalletLedger: ListWalletLedgerUseCase,
    private readonly reconcileWallet: ReconcileWalletUseCase,
  ) {}

  @Get(':walletId')
  @RequiredScopes('wallets:read')
  @ApiOperation({
    summary: 'Consulta uma wallet',
    description: 'Devolve o saldo atual e a versão da wallet.',
  })
  @ApiParam({ name: 'walletId', description: 'Id da wallet, em UUID' })
  @ApiOkResponse({ description: 'A wallet', type: WalletResponse })
  @ApiBadRequestResponse({
    description: 'O id não é um UUID (INVALID_REQUEST)',
    type: ErrorResponse,
  })
  @ApiNotFoundResponse({
    description: 'A wallet não existe (WALLET_NOT_FOUND)',
    type: ErrorResponse,
  })
  async find(@Param() parameters: unknown): Promise<WalletResponse> {
    const { walletId } = parseRequest(
      walletParametersSchema,
      parameters,
      'path',
    );

    const wallet = await this.getWallet.execute(walletId);

    return toWalletResponse(wallet);
  }

  @Get(':walletId/ledger')
  @RequiredScopes('wallets:read')
  @ApiOperation({
    summary: 'Lista o ledger de uma wallet',
    description:
      'Devolve os lançamentos do mais antigo para o mais novo, em páginas. O cursor é opaco e estável: como os lançamentos nunca mudam, a mesma página sempre traz os mesmos lançamentos.',
  })
  @ApiParam({ name: 'walletId', description: 'Id da wallet, em UUID' })
  @ApiQuery({
    name: 'cursor',
    required: false,
    description:
      'O nextCursor da página anterior. Sem ele, a lista começa do início',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    description: `Quantos lançamentos por página, de 1 a ${String(maximumLedgerPageSize)}. O padrão é ${String(defaultLedgerPageSize)}`,
  })
  @ApiOkResponse({
    description: 'Uma página do ledger',
    type: LedgerPageResponse,
  })
  @ApiBadRequestResponse({
    description:
      'O id não é um UUID, o limit está fora do intervalo (INVALID_REQUEST) ou o cursor não foi gerado pela API (INVALID_CURSOR)',
    type: ErrorResponse,
  })
  @ApiNotFoundResponse({
    description: 'A wallet não existe (WALLET_NOT_FOUND)',
    type: ErrorResponse,
  })
  async ledger(
    @Param() parameters: unknown,
    @Query() query: unknown,
  ): Promise<LedgerPageResponse> {
    const { walletId } = parseRequest(
      walletParametersSchema,
      parameters,
      'path',
    );
    const { cursor, limit } = parseRequest(ledgerQuerySchema, query, 'query');

    const afterWalletVersion =
      cursor === undefined ? undefined : decodeLedgerCursor(cursor);
    const pageSize = limit ?? defaultLedgerPageSize;

    const page = await this.listWalletLedger.execute({
      walletId,
      afterWalletVersion,
      limit: pageSize,
    });

    const items = page.entries.map((entry) => toLedgerEntryResponse(entry));
    const nextCursor =
      page.nextAfterWalletVersion === undefined
        ? null
        : encodeLedgerCursor(page.nextAfterWalletVersion);

    return { items, nextCursor };
  }

  @Post(':walletId/reconciliation')
  @HttpCode(HttpStatus.OK)
  @RequiredScopes('reconciliation:run')
  @ApiOperation({
    summary: 'Confere o saldo de uma wallet com o ledger',
    description:
      'Compara o saldo gravado com o saldo reconstruído pelo ledger, numa única leitura do banco, sem travar a wallet. Uma divergência não é corrigida: ela volta com consistent false, vai para o log e soma na métrica wallet_reconciliation_divergences_total.',
  })
  @ApiParam({ name: 'walletId', description: 'Id da wallet, em UUID' })
  @ApiOkResponse({
    description:
      'O resultado da conferência, consistente ou não. Uma divergência também responde 200, com consistent false',
    type: WalletReconciliationResponse,
  })
  @ApiBadRequestResponse({
    description: 'O id não é um UUID (INVALID_REQUEST)',
    type: ErrorResponse,
  })
  @ApiNotFoundResponse({
    description: 'A wallet não existe (WALLET_NOT_FOUND)',
    type: ErrorResponse,
  })
  async reconcile(
    @Param() parameters: unknown,
  ): Promise<WalletReconciliationResponse> {
    const { walletId } = parseRequest(
      walletParametersSchema,
      parameters,
      'path',
    );

    const reconciliation = await this.reconcileWallet.execute(walletId);

    return toWalletReconciliationResponse(reconciliation);
  }
}
