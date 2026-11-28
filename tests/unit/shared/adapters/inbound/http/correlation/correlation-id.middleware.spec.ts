import { describe, expect, it } from 'bun:test';
import type { NextFunction, Request, Response } from 'express';
import {
  type CorrelatedRequest,
  CorrelationIdMiddleware,
  correlationIdHeader,
  correlationIdOf,
  maximumCorrelationIdLength,
} from '../../../../../../../src/shared/adapters/inbound/http/correlation/correlation-id.middleware.js';
import { SequentialIdentifierGenerator } from '../../../../../../support/in-memory-wagering.js';
import { RecordingLogContext } from '../../../../../../support/recording-telemetry.js';

function run(header: string | string[] | undefined) {
  const request = {
    headers: header === undefined ? {} : { [correlationIdHeader]: header },
  } as unknown as Request & CorrelatedRequest;
  const headers: Record<string, string> = {};
  const response = {
    setHeader: (name: string, value: string) => {
      headers[name] = value;
    },
  } as unknown as Response;
  let nextCalls = 0;
  const next: NextFunction = () => {
    nextCalls += 1;
  };
  const logContext = new RecordingLogContext();

  new CorrelationIdMiddleware(
    new SequentialIdentifierGenerator('correlation'),
    logContext,
  ).use(request, response, next);

  return { request, headers, nextCalls, logContext };
}

describe('CorrelationIdMiddleware', () => {
  it('keeps the correlation id the caller sent and returns it', () => {
    const { request, headers, nextCalls } = run('caller-correlation');

    expect(request.correlationId).toBe('caller-correlation');
    expect(headers[correlationIdHeader]).toBe('caller-correlation');
    expect(nextCalls).toBe(1);
  });

  it.each([
    ['no header', undefined],
    ['an empty header', ''],
    ['a blank header', '   '],
    ['a repeated header', ['first', 'second']],
    ['a header that is too long', 'a'.repeat(maximumCorrelationIdLength + 1)],
  ])('generates a correlation id when there is %s', (_description, header) => {
    const { request, headers } = run(header);

    expect(request.correlationId).toBe('correlation-1');
    expect(headers[correlationIdHeader]).toBe('correlation-1');
  });

  it('accepts a header with exactly the maximum length', () => {
    const header = 'a'.repeat(maximumCorrelationIdLength);

    expect(run(header).request.correlationId).toBe(header);
  });
});

describe('correlationIdOf', () => {
  it('reads the correlation id of the request', () => {
    expect(correlationIdOf({ correlationId: 'correlation-1' })).toBe(
      'correlation-1',
    );
  });

  it('fails loudly when the middleware did not run', () => {
    expect(() => correlationIdOf({})).toThrow(
      'The correlation id middleware did not run',
    );
  });

  it('runs the rest of the request inside a log context with the correlation id', () => {
    const { logContext, nextCalls } = run('caller-correlation');

    expect(logContext.opened).toEqual([
      { correlationId: 'caller-correlation' },
    ]);
    expect(nextCalls).toBe(1);
  });
});
