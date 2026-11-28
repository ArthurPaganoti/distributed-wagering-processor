import { UniqueConstraintViolationException } from '@mikro-orm/postgresql';

export function isUniqueViolationOf(
  error: unknown,
  constraint: string,
): boolean {
  if (!(error instanceof UniqueConstraintViolationException)) {
    return false;
  }

  const violatedConstraint = (error as { constraint?: string }).constraint;

  return violatedConstraint === constraint;
}
