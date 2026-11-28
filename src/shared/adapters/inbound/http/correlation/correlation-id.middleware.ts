import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { IdentifierGeneratorPort } from '../../../../application/ports/identifier-generator.port.js';
import { LogContextPort } from '../../../../application/ports/log-context.port.js';
import { isBoundedNonBlankText } from '../validation/bounded-text.js';

export const correlationIdHeader = 'x-correlation-id';
export const maximumCorrelationIdLength = 128;

export interface CorrelatedRequest {
  correlationId?: string;
}

export function correlationIdOf(request: CorrelatedRequest): string {
  if (request.correlationId === undefined) {
    throw new Error('The correlation id middleware did not run');
  }

  return request.correlationId;
}

@Injectable()
export class CorrelationIdMiddleware implements NestMiddleware {
  constructor(
    private readonly identifiers: IdentifierGeneratorPort,
    private readonly logContext: LogContextPort,
  ) {}

  use(
    request: Request & CorrelatedRequest,
    response: Response,
    next: NextFunction,
  ): void {
    const receivedCorrelationId = request.headers[correlationIdHeader];
    const correlationId = isBoundedNonBlankText(
      receivedCorrelationId,
      maximumCorrelationIdLength,
    )
      ? receivedCorrelationId
      : this.identifiers.generate();

    request.correlationId = correlationId;
    response.setHeader(correlationIdHeader, correlationId);

    this.logContext.run({ correlationId }, next);
  }
}
