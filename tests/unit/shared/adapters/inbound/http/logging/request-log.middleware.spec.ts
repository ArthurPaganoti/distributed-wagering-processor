import { Logger } from '@nestjs/common';
import { describe, expect, it, spyOn } from 'bun:test';
import type { NextFunction, Request, Response } from 'express';
import type { CorrelatedRequest } from '../../../../../../../src/shared/adapters/inbound/http/correlation/correlation-id.middleware.js';
import {
  pathWithoutQueryOf,
  RequestLogMiddleware,
} from '../../../../../../../src/shared/adapters/inbound/http/logging/request-log.middleware.js';
import { FixedClock } from '../../../../../../support/in-memory-wagering.js';

describe('pathWithoutQueryOf', () => {
  it.each([
    ['/wallets/wallet-1/ledger?cursor=abc&limit=2', '/wallets/wallet-1/ledger'],
    ['/health/live', '/health/live'],
    ['/metrics?', '/metrics'],
  ])('keeps only the path of %s', (url, path) => {
    expect(pathWithoutQueryOf(url)).toBe(path);
  });
});

describe('RequestLogMiddleware', () => {
  it('logs the method, the path without the query, the status and the duration once the response finishes', () => {
    const logged: unknown[] = [];
    const logSpy = spyOn(Logger.prototype, 'log').mockImplementation(
      (message: unknown) => {
        logged.push(message);
      },
    );

    try {
      const clock = new FixedClock(new Date('2026-11-28T10:00:00.000Z'));
      let finish: () => void = () => undefined;
      const request = {
        method: 'GET',
        originalUrl: '/wallets/wallet-1/ledger?cursor=secret-cursor',
        correlationId: 'correlation-1',
      } as unknown as Request & CorrelatedRequest;
      const response = {
        statusCode: 200,
        once: (_event: string, listener: () => void) => {
          finish = listener;
        },
      } as unknown as Response;
      let nextCalls = 0;
      const next: NextFunction = () => {
        nextCalls += 1;
      };

      new RequestLogMiddleware(clock).use(request, response, next);

      expect(nextCalls).toBe(1);
      expect(logged).toEqual([]);

      clock.set(new Date('2026-11-28T10:00:00.042Z'));
      finish();

      expect(logged).toEqual([
        {
          message: 'HTTP request finished',
          correlationId: 'correlation-1',
          method: 'GET',
          path: '/wallets/wallet-1/ledger',
          statusCode: 200,
          durationMilliseconds: 42,
        },
      ]);
    } finally {
      logSpy.mockRestore();
    }
  });
});
