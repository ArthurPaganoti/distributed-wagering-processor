import { z } from 'zod';

export type Environment = Readonly<Record<string, string | undefined>>;

export type EnvironmentParseResult<Output> =
  | { readonly success: true; readonly data: Output }
  | { readonly success: false; readonly problems: readonly string[] };

export const requiredText = z.string().trim().min(1);

export const networkPort = z.coerce.number().int().min(1).max(65535);

export function parseEnvironment<Output>(
  schema: z.ZodType<Output>,
  environment: Environment,
): EnvironmentParseResult<Output> {
  const result = schema.safeParse(environment);

  if (result.success) {
    return { success: true, data: result.data };
  }

  return {
    success: false,
    problems: result.error.issues.map(
      (issue) => `${issue.path.join('.')}: ${issue.message}`,
    ),
  };
}
