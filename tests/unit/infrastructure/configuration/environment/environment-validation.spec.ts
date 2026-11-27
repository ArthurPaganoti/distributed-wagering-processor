import { describe, expect, it } from 'bun:test';
import { z } from 'zod';
import {
  networkPort,
  parseEnvironment,
  requiredText,
} from '../../../../../infrastructure/configuration/environment/environment-validation.js';

const exampleSchema = z.object({
  EXAMPLE_TEXT: requiredText,
  EXAMPLE_PORT: networkPort,
});

describe('requiredText', () => {
  it('accepts text and trims the surrounding spaces', () => {
    expect(requiredText.parse('  value  ')).toBe('value');
  });

  it.each(['', '   '])('rejects the blank value "%s"', (value) => {
    expect(requiredText.safeParse(value).success).toBe(false);
  });
});

describe('networkPort', () => {
  it.each([
    ['1', 1],
    ['3000', 3000],
    ['65535', 65535],
  ])('accepts the port %s', (value, expectedPort) => {
    expect(networkPort.parse(value)).toBe(expectedPort);
  });

  it.each(['0', '65536', 'not-a-number', '3000.5', '-1'])(
    'rejects the port %s',
    (value) => {
      expect(networkPort.safeParse(value).success).toBe(false);
    },
  );
});

describe('parseEnvironment', () => {
  it('returns the parsed data of a valid environment', () => {
    const result = parseEnvironment(exampleSchema, {
      EXAMPLE_TEXT: 'value',
      EXAMPLE_PORT: '8080',
    });

    expect(result).toEqual({
      success: true,
      data: { EXAMPLE_TEXT: 'value', EXAMPLE_PORT: 8080 },
    });
  });

  it('returns one readable problem per invalid variable', () => {
    const result = parseEnvironment(exampleSchema, {
      EXAMPLE_PORT: 'not-a-number',
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.problems).toHaveLength(2);
      expect(result.problems[0]).toStartWith('EXAMPLE_TEXT:');
      expect(result.problems[1]).toStartWith('EXAMPLE_PORT:');
    }
  });
});
