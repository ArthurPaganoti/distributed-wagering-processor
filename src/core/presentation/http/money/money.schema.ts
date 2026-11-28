import { z } from 'zod';
import { Money, type MoneyProps } from '../../../domain/money/money.js';

export const moneySchema = z
  .strictObject({
    amount: z.string().meta({
      description:
        'Valor decimal como texto, com até duas casas. Nunca como número',
      example: '25.00',
    }),
    currency: z.string().meta({
      description: 'Código ISO-4217 da moeda',
      example: 'BRL',
    }),
  })
  .meta({ description: 'Valor em dinheiro' });

export function moneyFromRequest(money: MoneyProps): Money {
  return Money.from({ amount: money.amount, currency: money.currency });
}
