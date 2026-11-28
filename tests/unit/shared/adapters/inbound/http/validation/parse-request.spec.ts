import { describe, expect, it } from 'bun:test';
import { z } from 'zod';
import { openApiSchemaOf } from '../../../../../../../src/shared/adapters/inbound/http/openapi/openapi-schema-of.js';
import { InvalidRequestError } from '../../../../../../../src/shared/adapters/inbound/http/validation/invalid-request.error.js';
import {
  invalidFieldsOf,
  parseRequest,
} from '../../../../../../../src/shared/adapters/inbound/http/validation/parse-request.js';
import { ApplicationError } from '../../../../../../../src/shared/errors/application.error.js';

const schema = z.strictObject({
  name: z.string().min(1),
  nested: z.strictObject({ size: z.number() }),
});

function failureOf(value: unknown): InvalidRequestError {
  try {
    parseRequest(schema, value, 'body');
  } catch (error) {
    return error as InvalidRequestError;
  }

  throw new Error('Expected the request to be refused');
}

describe('parseRequest', () => {
  it('returns the parsed value when it is valid', () => {
    expect(
      parseRequest(schema, { name: 'a', nested: { size: 1 } }, 'body'),
    ).toEqual({ name: 'a', nested: { size: 1 } });
  });

  it('refuses an invalid value naming the part of the request', () => {
    const error = failureOf({ name: '', nested: { size: 'big' } });

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect(error.code).toBe('INVALID_REQUEST');
    expect(error.message).toBe('The body of the request is invalid');
  });

  it('lists every invalid field with its path', () => {
    const error = failureOf({ name: '', nested: { size: 'big' }, extra: 1 });

    expect(error.details.map((detail) => detail.field)).toEqual([
      'name',
      'nested.size',
      '',
    ]);

    for (const detail of error.details) {
      expect(detail.message.length).toBeGreaterThan(0);
    }
  });

  it('refuses something that is not an object', () => {
    expect(() => parseRequest(schema, undefined, 'query')).toThrow(
      InvalidRequestError,
    );
  });
});

describe('invalidFieldsOf', () => {
  it('describes each issue with the path of the field and the message', () => {
    const result = schema.safeParse({ name: '', nested: { size: 'big' } });

    expect(result.success).toBe(false);
    expect(
      result.success
        ? []
        : invalidFieldsOf(result.error).map((field) => field.field),
    ).toEqual(['name', 'nested.size']);
  });
});

describe('openApiSchemaOf', () => {
  it('describes the schema in the openapi format', () => {
    expect(openApiSchemaOf(schema)).toEqual({
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1 },
        nested: {
          type: 'object',
          properties: { size: { type: 'number' } },
          required: ['size'],
          additionalProperties: false,
        },
      },
      required: ['name', 'nested'],
      additionalProperties: false,
    });
  });
});

describe('InvalidRequestError', () => {
  it('carries the code, the message and the invalid fields', () => {
    const details = [{ field: 'name', message: 'Required' }];

    const error = new InvalidRequestError('The body is invalid', details);

    expect(error).toBeInstanceOf(ApplicationError);
    expect(error.name).toBe('InvalidRequestError');
    expect(error.code).toBe('INVALID_REQUEST');
    expect(error.message).toBe('The body is invalid');
    expect(error.details).toEqual(details);
  });

  it('accepts a more specific code', () => {
    expect(
      new InvalidRequestError('No cursor', [], 'INVALID_CURSOR').code,
    ).toBe('INVALID_CURSOR');
  });
});
