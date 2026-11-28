import { ApiProperty } from '@nestjs/swagger';
import { MoneyResponse } from '../../../../../../shared/adapters/inbound/http/money/money.response.js';
import {
  type FailureCode,
  InfrastructureFailureCode,
  RejectionCode,
} from '../../../../domain/value-objects/failure-code.js';
import { WagerTransactionKind } from '../../../../domain/value-objects/wager-transaction-kind.js';
import { WagerTransactionStatus } from '../../../../domain/value-objects/wager-transaction-status.js';

const failureCodes = [
  ...Object.values(RejectionCode),
  ...Object.values(InfrastructureFailureCode),
];

export class SubmitWagerTransactionResponse {
  @ApiProperty({
    description: 'Id interno da transação',
    example: '0192f298-345e-7e38-af88-e43f851a819d',
  })
  readonly transactionId!: string;

  @ApiProperty({
    description: 'O estado da transação',
    enum: Object.values(WagerTransactionStatus),
    example: WagerTransactionStatus.Processed,
  })
  readonly status!: WagerTransactionStatus;

  @ApiProperty({
    description:
      'O saldo observado quando a transação terminou. É null enquanto ela espera a referência',
    type: MoneyResponse,
    nullable: true,
  })
  readonly balance!: MoneyResponse | null;

  @ApiProperty({
    description: 'O código da rejeição ou da falha. É null quando não houve',
    enum: failureCodes,
    nullable: true,
    example: null,
  })
  readonly failureCode!: FailureCode | null;

  @ApiProperty({
    description:
      'true quando a resposta é a de um pedido igual que já tinha sido processado',
    example: false,
  })
  readonly idempotentReplay!: boolean;
}

export class WagerTransactionResponse {
  @ApiProperty({
    description: 'Id interno da transação',
    example: '0192f298-345e-7e38-af88-e43f851a819d',
  })
  readonly id!: string;

  @ApiProperty({ description: 'O provedor', example: 'provider-a' })
  readonly providerId!: string;

  @ApiProperty({
    description: 'O id da operação no provedor',
    example: 'transaction-123',
  })
  readonly externalTransactionId!: string;

  @ApiProperty({
    description: 'O jogador',
    example: '0192f28f-5dc0-7d58-bdb2-814ad6a0f4a1',
  })
  readonly playerId!: string;

  @ApiProperty({
    description: 'A wallet',
    example: '0192f291-27dd-7d3f-8071-5f8685deef37',
  })
  readonly walletId!: string;

  @ApiProperty({ description: 'A rodada', example: 'round-987' })
  readonly roundId!: string;

  @ApiProperty({ description: 'O jogo', example: 'fortune-chimp' })
  readonly gameId!: string;

  @ApiProperty({
    description: 'O tipo da operação',
    enum: Object.values(WagerTransactionKind),
    example: WagerTransactionKind.Bet,
  })
  readonly kind!: WagerTransactionKind;

  @ApiProperty({ description: 'O valor da operação', type: MoneyResponse })
  readonly money!: MoneyResponse;

  @ApiProperty({
    description: 'O id, no provedor, da operação referenciada',
    type: String,
    nullable: true,
    example: null,
  })
  readonly referenceExternalTransactionId!: string | null;

  @ApiProperty({
    description: 'O id interno da operação referenciada, quando resolvida',
    type: String,
    nullable: true,
    example: null,
  })
  readonly referenceTransactionId!: string | null;

  @ApiProperty({
    description: 'O estado da transação',
    enum: Object.values(WagerTransactionStatus),
    example: WagerTransactionStatus.Processed,
  })
  readonly status!: WagerTransactionStatus;

  @ApiProperty({
    description: 'O código da rejeição ou da falha',
    enum: failureCodes,
    nullable: true,
    example: null,
  })
  readonly failureCode!: FailureCode | null;

  @ApiProperty({
    description: 'O saldo observado quando a transação terminou',
    type: MoneyResponse,
    nullable: true,
  })
  readonly balance!: MoneyResponse | null;

  @ApiProperty({
    description: 'Quando a transação foi recebida, em ISO-8601',
    example: '2026-11-28T15:00:00.000Z',
  })
  readonly createdAt!: string;

  @ApiProperty({
    description: 'Quando a transação foi processada, em ISO-8601',
    type: String,
    nullable: true,
    example: '2026-11-28T15:00:00.010Z',
  })
  readonly processedAt!: string | null;
}
