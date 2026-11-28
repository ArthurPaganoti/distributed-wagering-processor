import { ApiProperty } from '@nestjs/swagger';
import {
  MoneyResponse,
  toMoneyResponse,
} from '../../../../core/presentation/http/money/money.response.js';
import { LedgerDirection } from '../../domain/ledger-direction.js';
import type { WalletLedgerEntry } from '../../domain/wallet-ledger-entry.js';
import type { Wallet } from '../../domain/wallet.js';

export class WalletResponse {
  @ApiProperty({
    description: 'Id da wallet',
    example: '0192f291-27dd-7d3f-8071-5f8685deef37',
  })
  readonly id!: string;

  @ApiProperty({
    description: 'O jogador dono da wallet',
    example: '0192f28f-5dc0-7d58-bdb2-814ad6a0f4a1',
  })
  readonly playerId!: string;

  @ApiProperty({ description: 'Saldo atual', type: MoneyResponse })
  readonly balance!: MoneyResponse;

  @ApiProperty({
    description: 'Versão da wallet. Começa em 1 e sobe a cada movimento',
    example: 1,
  })
  readonly version!: number;
}

export class LedgerEntryResponse {
  @ApiProperty({
    description: 'Id do lançamento',
    example: '0192f2a0-1111-7aaa-8bbb-0123456789ab',
  })
  readonly id!: string;

  @ApiProperty({
    description: 'A transação que causou o movimento',
    example: '0192f298-345e-7e38-af88-e43f851a819d',
  })
  readonly transactionId!: string;

  @ApiProperty({
    description: 'Para que lado o saldo andou',
    enum: Object.values(LedgerDirection),
    example: LedgerDirection.Debit,
  })
  readonly direction!: LedgerDirection;

  @ApiProperty({ description: 'Valor do movimento', type: MoneyResponse })
  readonly money!: MoneyResponse;

  @ApiProperty({ description: 'Saldo antes do movimento', type: MoneyResponse })
  readonly balanceBefore!: MoneyResponse;

  @ApiProperty({
    description: 'Saldo depois do movimento',
    type: MoneyResponse,
  })
  readonly balanceAfter!: MoneyResponse;

  @ApiProperty({
    description: 'Versão da wallet depois do movimento',
    example: 2,
  })
  readonly walletVersion!: number;

  @ApiProperty({
    description: 'Quando o movimento aconteceu, em ISO-8601',
    example: '2026-11-28T15:00:00.000Z',
  })
  readonly createdAt!: string;
}

export class LedgerPageResponse {
  @ApiProperty({
    description: 'Os lançamentos, do mais antigo para o mais novo',
    type: [LedgerEntryResponse],
  })
  readonly items!: LedgerEntryResponse[];

  @ApiProperty({
    description:
      'Cursor da próxima página, para mandar no parâmetro cursor. É null na última página',
    type: String,
    nullable: true,
    example: 'eyJhZnRlcldhbGxldFZlcnNpb24iOjUwfQ',
  })
  readonly nextCursor!: string | null;
}

export function toWalletResponse(wallet: Wallet): WalletResponse {
  return {
    id: wallet.id,
    playerId: wallet.playerId,
    balance: toMoneyResponse(wallet.balance),
    version: wallet.version,
  };
}

export function toLedgerEntryResponse(
  entry: WalletLedgerEntry,
): LedgerEntryResponse {
  return {
    id: entry.id,
    transactionId: entry.transactionId,
    direction: entry.direction,
    money: toMoneyResponse(entry.money),
    balanceBefore: toMoneyResponse(entry.balanceBefore),
    balanceAfter: toMoneyResponse(entry.balanceAfter),
    walletVersion: entry.walletVersion,
    createdAt: entry.createdAt.toISOString(),
  };
}
