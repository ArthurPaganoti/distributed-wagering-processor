import { z } from 'zod';
import { moneySchema } from '../../../../../../shared/adapters/inbound/http/money/money.schema.js';
import { isBoundedNonBlankText } from '../../../../../../shared/adapters/inbound/http/validation/bounded-text.js';
import { InvalidRequestError } from '../../../../../../shared/adapters/inbound/http/validation/invalid-request.error.js';
import { submittableKinds } from '../../../../domain/services/wager-transaction-kind-policy.js';
import { WagerTransactionKind } from '../../../../domain/value-objects/wager-transaction-kind.js';

export const maximumTextLength = 255;
export const idempotencyKeyHeader = 'idempotency-key';

function boundedTextSchema(description: string, example: string) {
  return z
    .string()
    .min(1)
    .max(maximumTextLength)
    .meta({ description, example });
}

const submittableKindValues = submittableKinds as [
  WagerTransactionKind,
  ...WagerTransactionKind[],
];

const playerIdSchema = boundedTextSchema(
  'O jogador dono da wallet',
  '0192f28f-5dc0-7d58-bdb2-814ad6a0f4a1',
);

export const submitWagerTransactionBodySchema = z
  .strictObject({
    providerId: boundedTextSchema(
      'O provedor de jogos que mandou a operação',
      'provider-a',
    ),
    externalTransactionId: boundedTextSchema(
      'O id da operação no provedor',
      'transaction-123',
    ),
    playerId: playerIdSchema,
    walletId: z.uuid().meta({
      description: 'A wallet que a operação movimenta',
      example: '0192f291-27dd-7d3f-8071-5f8685deef37',
    }),
    roundId: boundedTextSchema('A rodada do jogo', 'round-987'),
    gameId: boundedTextSchema('O jogo', 'fortune-chimp'),
    kind: z.enum(submittableKindValues).meta({
      description:
        'O tipo da operação. OPENING é interno e não pode ser enviado',
      example: WagerTransactionKind.Bet,
    }),
    money: moneySchema,
    referenceExternalTransactionId: boundedTextSchema(
      'O id, no provedor, da operação referenciada. Obrigatório em REFUND e ROLLBACK, proibido em BET',
      'transaction-100',
    ).optional(),
  })
  .meta({ description: 'A operação enviada pelo provedor' });

export const openWalletBodySchema = z
  .strictObject({
    playerId: playerIdSchema,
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
  if (!isBoundedNonBlankText(value, maximumTextLength)) {
    throw new InvalidRequestError(
      `The ${idempotencyKeyHeader} header is required and must have from 1 to ${String(maximumTextLength)} characters`,
      [{ field: idempotencyKeyHeader, message: 'Required' }],
      'IDEMPOTENCY_KEY_REQUIRED',
    );
  }

  return value;
}
