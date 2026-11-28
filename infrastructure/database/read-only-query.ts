import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import { translateTransientFailure } from './translate-transient-failure.js';

export const readOptions = { disableIdentityMap: true } as const;

export function readOnlyQuery<Result>(
  objectRelationalMapper: MikroORM,
  query: (entityManager: EntityManager) => Promise<Result>,
): Promise<Result> {
  return translateTransientFailure(() =>
    query(objectRelationalMapper.em.fork()),
  );
}
