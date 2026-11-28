import { z } from 'zod';
import {
  type InvalidField,
  InvalidRequestError,
} from '../../../../../shared/adapters/inbound/http/validation/invalid-request.error.js';
import { invalidFieldsOf } from '../../../../../shared/adapters/inbound/http/validation/parse-request.js';
import {
  maximumTextLength,
  submitWagerTransactionBodySchema,
} from '../http/dto/wager-transaction.requests.js';

export const invalidMessageCode = 'INVALID_MESSAGE';

const wagerTransactionRequestedType = 'WagerTransactionRequested';
const wholeMessageField = 'body';

const wagerTransactionRequestedSchema = z.strictObject({
  messageId: z.string().min(1).max(maximumTextLength),
  type: z.literal(wagerTransactionRequestedType),
  occurredAt: z.iso.datetime(),
  data: submitWagerTransactionBodySchema.extend({
    idempotencyKey: z.string().trim().min(1).max(maximumTextLength),
  }),
});

export type WagerTransactionRequested = z.infer<
  typeof wagerTransactionRequestedSchema
>;

function invalidMessage(details: readonly InvalidField[]): InvalidRequestError {
  return new InvalidRequestError(
    'The message is not a valid WagerTransactionRequested',
    details,
    invalidMessageCode,
  );
}

export function parseWagerTransactionRequested(
  body: string,
): WagerTransactionRequested {
  let content: unknown;

  try {
    content = JSON.parse(body);
  } catch {
    throw invalidMessage([
      { field: wholeMessageField, message: 'The body is not json' },
    ]);
  }

  const result = wagerTransactionRequestedSchema.safeParse(content);

  if (!result.success) {
    throw invalidMessage(invalidFieldsOf(result.error));
  }

  return result.data;
}
