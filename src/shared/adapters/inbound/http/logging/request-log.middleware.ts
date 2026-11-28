import { Injectable, Logger, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { ClockPort } from '../../../../application/ports/clock.port.js';
import type { CorrelatedRequest } from '../correlation/correlation-id.middleware.js';

const requestFinishedEvent = 'finish';
const requestLogMessage = 'HTTP request finished';
const queryStringSeparator = '?';

export function pathWithoutQueryOf(url: string): string {
  const [path = url] = url.split(queryStringSeparator);

  return path;
}

@Injectable()
export class RequestLogMiddleware implements NestMiddleware {
  private readonly logger = new Logger(RequestLogMiddleware.name);

  constructor(private readonly clock: ClockPort) {}

  use(
    request: Request & CorrelatedRequest,
    response: Response,
    next: NextFunction,
  ): void {
    const startedAt = this.clock.now();

    response.once(requestFinishedEvent, () => {
      this.logger.log({
        message: requestLogMessage,
        correlationId: request.correlationId,
        method: request.method,
        path: pathWithoutQueryOf(request.originalUrl),
        statusCode: response.statusCode,
        durationMilliseconds: this.clock.now().getTime() - startedAt.getTime(),
      });
    });

    next();
  }
}
