import { ApplicationError } from '../../../../errors/application.error.js';

export interface InvalidField {
  readonly field: string;
  readonly message: string;
}

export class InvalidRequestError extends ApplicationError {
  constructor(
    message: string,
    readonly details: readonly InvalidField[],
    code = 'INVALID_REQUEST',
  ) {
    super(code, message);
  }
}
