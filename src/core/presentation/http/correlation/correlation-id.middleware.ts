import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { IdentifierGeneratorPort } from '../../../application/ports/identifier-generator.port.js';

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
  constructor(private readonly identifiers: IdentifierGeneratorPort) {}

  use(
    request: Request & CorrelatedRequest,
    response: Response,
    next: NextFunction,
  ): void {
    const received = request.headers[correlationIdHeader];
    const correlationId =
      typeof received === 'string' &&
      received.trim().length > 0 &&
      received.length <= maximumCorrelationIdLength
        ? received
        : this.identifiers.generate();
    request.correlationId = correlationId;
    response.setHeader(correlationIdHeader, correlationId);
    next();
  }
}
