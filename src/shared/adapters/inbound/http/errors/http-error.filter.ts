import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { errorCodeOf } from '../../../../errors/error-code-of.js';
import { InvalidRequestError } from '../validation/invalid-request.error.js';
import type { ErrorResponse } from './error.response.js';
import {
  errorCodeByHttpStatus,
  genericHttpErrorCode,
  httpStatusByErrorCode,
  internalErrorCode,
  internalErrorMessage,
  retryAfterHeader,
  retryAfterSeconds,
} from './http-status-by-error-code.js';

interface ResolvedError {
  readonly status: number;
  readonly body: ErrorResponse;
}

@Catch()
export class HttpErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpErrorFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const { status, body } = this.resolve(exception);

    if (status === HttpStatus.SERVICE_UNAVAILABLE) {
      response.setHeader(retryAfterHeader, String(retryAfterSeconds));
    }

    response.status(status).json(body);
  }

  private resolve(exception: unknown): ResolvedError {
    if (exception instanceof HttpException) {
      return HttpErrorFilter.fromHttpException(exception);
    }

    const code = errorCodeOf(exception);
    const status = code === undefined ? undefined : httpStatusByErrorCode[code];
    const isKnownError =
      code !== undefined && status !== undefined && exception instanceof Error;

    if (isKnownError) {
      const { message } = exception;

      if (exception instanceof InvalidRequestError) {
        return {
          status,
          body: { code, message, details: exception.details },
        };
      }

      return { status, body: { code, message } };
    }

    this.logger.error(exception);

    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      body: { code: internalErrorCode, message: internalErrorMessage },
    };
  }

  private static fromHttpException(exception: HttpException): ResolvedError {
    const status = exception.getStatus();
    const { message } = exception;
    const stableCode = errorCodeOf(exception.getResponse());

    if (stableCode !== undefined) {
      return { status, body: { code: stableCode, message } };
    }

    const code = errorCodeByHttpStatus[status] ?? genericHttpErrorCode;

    return { status, body: { code, message } };
  }
}
