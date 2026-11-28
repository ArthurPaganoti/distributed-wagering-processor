import type { z } from 'zod';
import {
  type InvalidField,
  InvalidRequestError,
} from './invalid-request.error.js';

const fieldPathSeparator = '.';

export function invalidFieldsOf(error: z.ZodError): InvalidField[] {
  return error.issues.map((issue) => ({
    field: issue.path.map(String).join(fieldPathSeparator),
    message: issue.message,
  }));
}

export function parseRequest<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown,
  part: string,
): z.infer<Schema> {
  const result = schema.safeParse(value);

  if (!result.success) {
    throw new InvalidRequestError(
      `The ${part} of the request is invalid`,
      invalidFieldsOf(result.error),
    );
  }

  return result.data;
}
