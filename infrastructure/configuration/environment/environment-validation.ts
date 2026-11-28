import { z } from 'zod';
import { InvalidConfigurationError } from '../errors/invalid-configuration.error.js';

export type Environment = Readonly<Record<string, string | undefined>>;

export type EnvironmentParseResult<Output> =
  | { readonly success: true; readonly data: Output }
  | { readonly success: false; readonly problems: readonly string[] };

export const requiredText = z.string().trim().min(1);

export const networkPort = z.coerce.number().int().min(1).max(65535);

export function boundedWholeNumber(
  minimum: number,
  maximum: number,
  fallback: number,
) {
  return z.coerce.number().int().min(minimum).max(maximum).default(fallback);
}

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

export function mapEnvironment<Parsed, Output>(
  schema: z.ZodType<Parsed>,
  environment: Environment,
  build: (parsed: Parsed) => Output,
): EnvironmentParseResult<Output> {
  const result = parseEnvironment(schema, environment);

  if (!result.success) {
    return result;
  }

  return { success: true, data: build(result.data) };
}

export function configurationOrThrow<Output>(
  result: EnvironmentParseResult<Output>,
): Output {
  if (!result.success) {
    throw new InvalidConfigurationError(result.problems);
  }

  return result.data;
}
