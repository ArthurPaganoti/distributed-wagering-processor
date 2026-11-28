import { z } from 'zod';
import { moneySchema } from '../../../../core/presentation/http/money/money.schema.js';
import { InvalidRequestError } from '../../../../core/presentation/http/validation/invalid-request.error.js';
import { WagerTransactionKind } from '../../domain/wager-transaction-kind.js';

export const maximumTextLength = 255;
export const idempotencyKeyHeader = 'idempotency-key';

function text(description: string, example: string) {
  return z
    .string()
    .min(1)
    .max(maximumTextLength)
    .meta({ description, example });
}

export const submittableKinds = [
  WagerTransactionKind.Bet,
  WagerTransactionKind.Win,
  WagerTransactionKind.Loss,
  WagerTransactionKind.Refund,
  WagerTransactionKind.Rollback,
] as const;

export const submitWagerTransactionBodySchema = z
  .strictObject({
    providerId: text('O provedor de jogos que mandou a operação', 'provider-a'),
    externalTransactionId: text(
      'O id da operação no provedor',
      'transaction-123',
    ),
    playerId: text(
      'O jogador dono da wallet',
      '0192f28f-5dc0-7d58-bdb2-814ad6a0f4a1',
    ),
    walletId: z.uuid().meta({
      description: 'A wallet que a operação movimenta',
      example: '0192f291-27dd-7d3f-8071-5f8685deef37',
    }),
    roundId: text('A rodada do jogo', 'round-987'),
    gameId: text('O jogo', 'fortune-chimp'),
    kind: z.enum(submittableKinds).meta({
      description:
        'O tipo da operação. OPENING é interno e não pode ser enviado',
      example: WagerTransactionKind.Bet,
    }),
    money: moneySchema,
    referenceExternalTransactionId: text(
      'O id, no provedor, da operação referenciada. Obrigatório em REFUND e ROLLBACK, proibido em BET',
      'transaction-100',
    ).optional(),
  })
  .meta({ description: 'A operação enviada pelo provedor' });

export const openWalletBodySchema = z
  .strictObject({
    playerId: text(
      'O jogador dono da wallet',
      '0192f28f-5dc0-7d58-bdb2-814ad6a0f4a1',
    ),
    initialBalance: moneySchema,
  })
  .meta({ description: 'A wallet a abrir' });

export const transactionParametersSchema = z.strictObject({
  transactionId: z.uuid(),
});

export const providerTransactionParametersSchema = z.strictObject({
  providerId: z.string().min(1).max(maximumTextLength),
  externalTransactionId: z.string().min(1).max(maximumTextLength),
});

export function idempotencyKeyOf(value: string | string[] | undefined): string {
  if (
    typeof value !== 'string' ||
    value.trim().length === 0 ||
    value.length > maximumTextLength
  ) {
    throw new InvalidRequestError(
      `The ${idempotencyKeyHeader} header is required and must have from 1 to ${String(maximumTextLength)} characters`,
      [{ field: idempotencyKeyHeader, message: 'Required' }],
      'IDEMPOTENCY_KEY_REQUIRED',
    );
  }
  return value;
}
