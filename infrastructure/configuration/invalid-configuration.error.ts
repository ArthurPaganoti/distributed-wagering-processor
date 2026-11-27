export class InvalidConfigurationError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`Invalid environment configuration: ${problems.join('; ')}`);
    this.name = 'InvalidConfigurationError';
    this.problems = problems;
  }
}
