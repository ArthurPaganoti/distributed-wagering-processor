import type { ApiBodyOptions } from '@nestjs/swagger';
import { z } from 'zod';
import { InvalidRequestError } from './invalid-request.error.js';

export function parseRequest<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown,
  part: string,
): z.infer<Schema> {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new InvalidRequestError(
      `The ${part} of the request is invalid`,
      result.error.issues.map((issue) => ({
        field: issue.path.map(String).join('.'),
        message: issue.message,
      })),
    );
  }
  return result.data;
}

export type OpenApiSchema = Extract<
  ApiBodyOptions,
  { schema: unknown }
>['schema'];

export function openApiSchemaOf(schema: z.ZodType): OpenApiSchema {
  return z.toJSONSchema(schema, { target: 'openapi-3.0' }) as OpenApiSchema;
}
