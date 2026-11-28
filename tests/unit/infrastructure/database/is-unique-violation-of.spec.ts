import {
  CheckConstraintViolationException,
  UniqueConstraintViolationException,
} from '@mikro-orm/postgresql';
import { describe, expect, it } from 'bun:test';
import { isUniqueViolationOf } from '../../../../infrastructure/database/is-unique-violation-of.js';

function uniqueViolation(constraint: string | undefined) {
  return Object.assign(
    new UniqueConstraintViolationException(new Error('unique')),
    {
      constraint,
    },
  );
}

describe('isUniqueViolationOf', () => {
  it('recognizes a unique violation of the constraint', () => {
    expect(
      isUniqueViolationOf(
        uniqueViolation('wallets_player_currency_unique'),
        'wallets_player_currency_unique',
      ),
    ).toBe(true);
  });

  it('does not take a unique violation of another constraint', () => {
    expect(
      isUniqueViolationOf(
        uniqueViolation('other_unique'),
        'wallets_player_currency_unique',
      ),
    ).toBe(false);
  });

  it('does not take a unique violation without a constraint name', () => {
    expect(
      isUniqueViolationOf(
        uniqueViolation(undefined),
        'wallets_player_currency_unique',
      ),
    ).toBe(false);
  });

  it.each([
    [
      'another kind of violation',
      Object.assign(new CheckConstraintViolationException(new Error('check')), {
        constraint: 'wallets_player_currency_unique',
      }),
    ],
    ['a plain error', new Error('x')],
    ['something that is not an error', 'failure'],
  ])('does not take %s', (_description, error) => {
    expect(isUniqueViolationOf(error, 'wallets_player_currency_unique')).toBe(
      false,
    );
  });
});
