import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { InvalidRequestError } from '../validation/invalid-request.error.js';
import type { ErrorResponse } from './error.response.js';
import {
  errorCodeByHttpStatus,
  httpStatusByErrorCode,
  retryAfterInSeconds,
} from './http-status-by-error-code.js';

interface ResolvedError {
  readonly status: number;
  readonly body: ErrorResponse;
}

function codeOf(exception: unknown): string | undefined {
  if (exception instanceof Error && 'code' in exception) {
    const { code } = exception as { code: unknown };
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

@Catch()
export class HttpErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpErrorFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const { status, body } = this.resolve(exception);
    if (status === HttpStatus.SERVICE_UNAVAILABLE) {
      response.setHeader('Retry-After', String(retryAfterInSeconds));
    }
    response.status(status).json(body);
  }

  private resolve(exception: unknown): ResolvedError {
    if (exception instanceof HttpException) {
      return HttpErrorFilter.fromHttpException(exception);
    }
    const code = codeOf(exception);
    const status = code === undefined ? undefined : httpStatusByErrorCode[code];
    if (
      code !== undefined &&
      status !== undefined &&
      exception instanceof Error
    ) {
      return {
        status,
        body: {
          code,
          message: exception.message,
          ...(exception instanceof InvalidRequestError
            ? { details: exception.details }
            : {}),
        },
      };
    }
    this.logger.error(exception);
    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      body: { code: 'INTERNAL_ERROR', message: 'Unexpected error' },
    };
  }

  private static fromHttpException(exception: HttpException): ResolvedError {
    const status = exception.getStatus();
    const answer = exception.getResponse();
    if (
      typeof answer === 'object' &&
      'code' in answer &&
      typeof answer.code === 'string'
    ) {
      return {
        status,
        body: { code: answer.code, message: exception.message },
      };
    }
    return {
      status,
      body: {
        code: errorCodeByHttpStatus[status] ?? 'HTTP_ERROR',
        message: exception.message,
      },
    };
  }
}
