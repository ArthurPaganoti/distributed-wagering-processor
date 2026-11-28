import { describe, expect, it } from 'bun:test';
import { ApplicationError } from '../../../../src/shared/errors/application.error.js';
import { CodedError } from '../../../../src/shared/errors/coded-error.js';
import { describeReceivedValue } from '../../../../src/shared/errors/describe-received-value.js';
import { DomainError } from '../../../../src/shared/errors/domain.error.js';

class SomethingWentWrong extends DomainError {
  constructor() {
    super('SOMETHING_WENT_WRONG', 'Something went wrong');
  }
}

class SomethingWasRefused extends ApplicationError {
  constructor() {
    super('SOMETHING_WAS_REFUSED', 'Something was refused');
  }
}

describe('CodedError', () => {
  it.each([
    [
      'a domain error',
      new SomethingWentWrong(),
      'SOMETHING_WENT_WRONG',
      'SomethingWentWrong',
    ],
    [
      'an application error',
      new SomethingWasRefused(),
      'SOMETHING_WAS_REFUSED',
      'SomethingWasRefused',
    ],
  ])(
    'gives %s a stable code and the name of its class',
    (_description, error, code, name) => {
      expect(error).toBeInstanceOf(CodedError);
      expect(error).toBeInstanceOf(Error);
      expect(error.code).toBe(code);
      expect(error.name).toBe(name);
    },
  );

  it('keeps domain and application errors apart', () => {
    expect(new SomethingWentWrong()).not.toBeInstanceOf(ApplicationError);
    expect(new SomethingWasRefused()).not.toBeInstanceOf(DomainError);
  });
});

describe('describeReceivedValue', () => {
  it.each([
    ['text', 'brl', '"brl"'],
    ['a number', 25, '25'],
    ['an object', { value: 1 }, '{"value":1}'],
    ['nothing', undefined, 'undefined'],
  ])('describes %s', (_description, value, expected) => {
    expect(describeReceivedValue(value)).toBe(expected);
  });
});
