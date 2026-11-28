import { ApiProperty } from '@nestjs/swagger';
import type { Money } from '../../../../domain/money/money.js';

export class MoneyResponse {
  @ApiProperty({
    description: 'Valor decimal como texto, sempre com duas casas',
    example: '975.00',
  })
  readonly amount!: string;

  @ApiProperty({ description: 'Código ISO-4217 da moeda', example: 'BRL' })
  readonly currency!: string;
}

export function toMoneyResponse(money: Money): MoneyResponse {
  return money.toJSON();
}

export function toOptionalMoneyResponse(
  money: Money | undefined,
): MoneyResponse | null {
  return money === undefined ? null : toMoneyResponse(money);
}
