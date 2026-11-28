import { describe, expect, it } from 'bun:test';
import { ApplicationConfiguration } from '../../../../../infrastructure/configuration/application/application-configuration.js';
import { InvalidConfigurationError } from '../../../../../infrastructure/configuration/errors/invalid-configuration.error.js';

const validEnvironment: Readonly<Record<string, string>> = {
  NODE_ENV: 'development',
  PORT: '3000',
  LOG_LEVEL: 'info',
  AUTH_MODE: 'disabled',
};

function environmentWith(
  overrides: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  return { ...validEnvironment, ...overrides };
}

function problemsOf(
  environment: Readonly<Record<string, string | undefined>>,
): readonly string[] {
  const result = ApplicationConfiguration.parse(environment);

  return result.success ? [] : result.problems;
}

describe('ApplicationConfiguration', () => {
  describe('parse', () => {
    it('maps every variable of a valid environment', () => {
      const result = ApplicationConfiguration.parse(validEnvironment);

      expect(result.success).toBe(true);

      if (result.success) {
        expect(result.data.nodeEnvironment).toBe('development');
        expect(result.data.logLevel).toBe('info');
        expect(result.data.authenticationMode).toBe('disabled');
        expect(result.data.http).toEqual({ port: 3000 });
      }
    });

    it('applies defaults when optional variables are missing', () => {
      const result = ApplicationConfiguration.parse({ AUTH_MODE: 'disabled' });

      expect(result.success).toBe(true);

      if (result.success) {
        expect(result.data.nodeEnvironment).toBe('development');
        expect(result.data.http.port).toBe(3000);
        expect(result.data.logLevel).toBe('info');
      }
    });

    it('ignores variables that belong to other configurations', () => {
      const result = ApplicationConfiguration.parse(
        environmentWith({ POSTGRES_HOST: 'localhost' }),
      );

      expect(result.success).toBe(true);
    });

    it('rejects the environment when AUTH_MODE is missing', () => {
      const problems = problemsOf(environmentWith({ AUTH_MODE: undefined }));

      expect(problems).toHaveLength(1);
      expect(problems[0]).toStartWith('AUTH_MODE:');
    });

    it.each(['0', '65536', 'not-a-number', '3000.5', '-1'])(
      'rejects the port value %s',
      (portValue) => {
        const problems = problemsOf(environmentWith({ PORT: portValue }));

        expect(problems).toHaveLength(1);
        expect(problems[0]).toStartWith('PORT:');
      },
    );

    it.each([
      ['NODE_ENV', 'staging'],
      ['LOG_LEVEL', 'verbose'],
      ['AUTH_MODE', 'keycloak'],
    ])('rejects %s with the unsupported value %s', (variableName, value) => {
      const problems = problemsOf(environmentWith({ [variableName]: value }));

      expect(problems[0]).toStartWith(`${variableName}:`);
    });

    it('reports every problem at once', () => {
      const problems = problemsOf(
        environmentWith({ PORT: 'not-a-number', LOG_LEVEL: 'verbose' }),
      );

      expect(problems).toHaveLength(2);
    });
  });

  describe('fromEnvironment', () => {
    it('returns the configuration of a valid environment', () => {
      const configuration =
        ApplicationConfiguration.fromEnvironment(validEnvironment);

      expect(configuration).toBeInstanceOf(ApplicationConfiguration);
      expect(configuration.http.port).toBe(3000);
    });

    it('throws an invalid configuration error listing the problems', () => {
      expect(() =>
        ApplicationConfiguration.fromEnvironment(
          environmentWith({ AUTH_MODE: undefined }),
        ),
      ).toThrow(InvalidConfigurationError);
    });
  });

  describe('isProduction', () => {
    it('returns true when the node environment is production', () => {
      const configuration = ApplicationConfiguration.fromEnvironment(
        environmentWith({ NODE_ENV: 'production' }),
      );

      expect(configuration.isProduction()).toBe(true);
    });

    it.each(['development', 'test'])(
      'returns false when the node environment is %s',
      (nodeEnvironment) => {
        const configuration = ApplicationConfiguration.fromEnvironment(
          environmentWith({ NODE_ENV: nodeEnvironment }),
        );

        expect(configuration.isProduction()).toBe(false);
      },
    );
  });
});
