import { describe, expect, it } from 'bun:test';
import { DatabaseConfiguration } from '../../../../../infrastructure/configuration/database/database-configuration.js';
import { InvalidConfigurationError } from '../../../../../infrastructure/configuration/errors/invalid-configuration.error.js';

const validEnvironment: Readonly<Record<string, string>> = {
  POSTGRES_HOST: 'localhost',
  POSTGRES_PORT: '5432',
  POSTGRES_USER: 'wagering',
  POSTGRES_PASSWORD: 'wagering',
  POSTGRES_DB: 'wagering',
};

function environmentWith(
  overrides: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  return { ...validEnvironment, ...overrides };
}

function problemsOf(
  environment: Readonly<Record<string, string | undefined>>,
): readonly string[] {
  const result = DatabaseConfiguration.parse(environment);

  return result.success ? [] : result.problems;
}

describe('DatabaseConfiguration', () => {
  describe('parse', () => {
    it('maps every variable of a valid environment', () => {
      const result = DatabaseConfiguration.parse(validEnvironment);

      expect(result.success).toBe(true);

      if (result.success) {
        expect(result.data.host).toBe('localhost');
        expect(result.data.port).toBe(5432);
        expect(result.data.username).toBe('wagering');
        expect(result.data.password).toBe('wagering');
        expect(result.data.databaseName).toBe('wagering');
      }
    });

    it('ignores variables that belong to other configurations', () => {
      const result = DatabaseConfiguration.parse(
        environmentWith({ AWS_REGION: 'us-east-1' }),
      );

      expect(result.success).toBe(true);
    });

    it.each([
      'POSTGRES_HOST',
      'POSTGRES_PORT',
      'POSTGRES_USER',
      'POSTGRES_PASSWORD',
      'POSTGRES_DB',
    ])('rejects the environment when %s is missing', (variableName) => {
      const problems = problemsOf(
        environmentWith({ [variableName]: undefined }),
      );

      expect(problems).toHaveLength(1);
      expect(problems[0]).toStartWith(`${variableName}:`);
    });

    it.each([
      'POSTGRES_HOST',
      'POSTGRES_USER',
      'POSTGRES_PASSWORD',
      'POSTGRES_DB',
    ])('rejects the environment when %s is blank', (variableName) => {
      const problems = problemsOf(environmentWith({ [variableName]: '   ' }));

      expect(problems[0]).toStartWith(`${variableName}:`);
    });

    it.each(['0', '65536', 'not-a-number', '5432.5', '-1'])(
      'rejects the port value %s',
      (portValue) => {
        const problems = problemsOf(
          environmentWith({ POSTGRES_PORT: portValue }),
        );

        expect(problems).toHaveLength(1);
        expect(problems[0]).toStartWith('POSTGRES_PORT:');
      },
    );

    it('reports every problem at once', () => {
      const problems = problemsOf(
        environmentWith({ POSTGRES_HOST: undefined, POSTGRES_PORT: 'abc' }),
      );

      expect(problems).toHaveLength(2);
    });
  });

  describe('fromEnvironment', () => {
    it('returns the configuration of a valid environment', () => {
      const configuration =
        DatabaseConfiguration.fromEnvironment(validEnvironment);

      expect(configuration).toBeInstanceOf(DatabaseConfiguration);
      expect(configuration.databaseName).toBe('wagering');
    });

    it('throws an invalid configuration error listing the problems', () => {
      expect(() =>
        DatabaseConfiguration.fromEnvironment(
          environmentWith({ POSTGRES_HOST: undefined }),
        ),
      ).toThrow(InvalidConfigurationError);
    });
  });
});
