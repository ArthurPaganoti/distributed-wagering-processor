import { ApplicationError } from '../../errors/application.error.js';

export class TemporarilyUnavailableError extends ApplicationError {
  constructor(
    readonly dependency: string,
    cause: unknown,
  ) {
    super(
      'TEMPORARILY_UNAVAILABLE',
      `The ${dependency} is temporarily unavailable`,
    );
    this.cause = cause;
  }
}
