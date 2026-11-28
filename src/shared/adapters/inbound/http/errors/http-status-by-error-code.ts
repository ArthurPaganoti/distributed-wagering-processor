import { HttpStatus } from '@nestjs/common';

export const retryAfterSeconds = 1;
export const retryAfterHeader = 'Retry-After';
export const internalErrorCode = 'INTERNAL_ERROR';
export const internalErrorMessage = 'Unexpected error';
export const genericHttpErrorCode = 'HTTP_ERROR';
export const unauthenticatedCode = 'AUTH_UNAUTHENTICATED';
export const forbiddenCode = 'AUTH_FORBIDDEN';

export const httpStatusByErrorCode: Readonly<Record<string, HttpStatus>> = {
  INVALID_REQUEST: HttpStatus.BAD_REQUEST,
  IDEMPOTENCY_KEY_REQUIRED: HttpStatus.BAD_REQUEST,
  INVALID_CURSOR: HttpStatus.BAD_REQUEST,
  INVALID_AMOUNT: HttpStatus.BAD_REQUEST,
  INVALID_CURRENCY: HttpStatus.BAD_REQUEST,
  NEGATIVE_INITIAL_BALANCE: HttpStatus.BAD_REQUEST,
  KIND_NOT_SUBMITTABLE: HttpStatus.BAD_REQUEST,
  RESERVED_PROVIDER: HttpStatus.BAD_REQUEST,
  INVALID_TRANSACTION_AMOUNT: HttpStatus.BAD_REQUEST,
  REFERENCE_REQUIRED: HttpStatus.BAD_REQUEST,
  REFERENCE_NOT_ALLOWED: HttpStatus.BAD_REQUEST,
  AUTH_PROVIDER_MISMATCH: HttpStatus.FORBIDDEN,
  WALLET_NOT_FOUND: HttpStatus.NOT_FOUND,
  TRANSACTION_NOT_FOUND: HttpStatus.NOT_FOUND,
  IDEMPOTENCY_KEY_CONFLICT: HttpStatus.CONFLICT,
  EXTERNAL_TRANSACTION_CONFLICT: HttpStatus.CONFLICT,
  WALLET_ALREADY_EXISTS: HttpStatus.CONFLICT,
  AMOUNT_OUT_OF_RANGE: HttpStatus.UNPROCESSABLE_ENTITY,
  TEMPORARILY_UNAVAILABLE: HttpStatus.SERVICE_UNAVAILABLE,
  CONCURRENT_WALLET_UPDATE: HttpStatus.SERVICE_UNAVAILABLE,
};

export const errorCodeByHttpStatus: Readonly<Record<number, string>> = {
  [HttpStatus.BAD_REQUEST]: 'INVALID_REQUEST',
  [HttpStatus.UNAUTHORIZED]: unauthenticatedCode,
  [HttpStatus.FORBIDDEN]: forbiddenCode,
  [HttpStatus.NOT_FOUND]: 'ROUTE_NOT_FOUND',
  [HttpStatus.METHOD_NOT_ALLOWED]: 'METHOD_NOT_ALLOWED',
  [HttpStatus.PAYLOAD_TOO_LARGE]: 'PAYLOAD_TOO_LARGE',
  [HttpStatus.UNSUPPORTED_MEDIA_TYPE]: 'UNSUPPORTED_MEDIA_TYPE',
};
