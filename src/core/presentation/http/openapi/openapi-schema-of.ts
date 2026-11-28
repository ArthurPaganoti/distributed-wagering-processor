import type { ApiBodyOptions } from '@nestjs/swagger';
import { z } from 'zod';

export type OpenApiSchema = Extract<
  ApiBodyOptions,
  { schema: unknown }
>['schema'];

export function openApiSchemaOf(schema: z.ZodType): OpenApiSchema {
  return z.toJSONSchema(schema, { target: 'openapi-3.0' }) as OpenApiSchema;
}
