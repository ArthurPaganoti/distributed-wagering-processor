import { describe, expect, it } from 'bun:test';
import { z } from 'zod';
import {
  configurationOrThrow,
  mapEnvironment,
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

describe('mapEnvironment', () => {
  const schema = z.object({ PORT: networkPort });

  it('builds the configuration from a valid environment', () => {
    expect(
      mapEnvironment(schema, { PORT: '3000' }, (parsed) => parsed.PORT * 2),
    ).toEqual({ success: true, data: 6000 });
  });

  it('returns the problems of an invalid environment without building', () => {
    let built = false;

    const result = mapEnvironment(schema, { PORT: 'x' }, () => {
      built = true;

      return 0;
    });

    expect(result.success).toBe(false);
    expect(built).toBe(false);
  });
});

describe('configurationOrThrow', () => {
  it('returns the configuration of a successful result', () => {
    expect(configurationOrThrow({ success: true, data: 'configuration' })).toBe(
      'configuration',
    );
  });

  it('throws an invalid configuration error with every problem', () => {
    expect(() =>
      configurationOrThrow({ success: false, problems: ['A: bad', 'B: bad'] }),
    ).toThrow('Invalid environment configuration: A: bad; B: bad');
  });
});
