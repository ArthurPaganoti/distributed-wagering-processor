import {
  type ArgumentsHost,
  BadRequestException,
  HttpException,
  HttpStatus,
  Logger,
  type LoggerService,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'bun:test';
import { InvalidTransactionStateError } from '../../../../../../../src/modules/wagering/domain/errors/invalid-transaction-state.error.js';
import { HttpErrorFilter } from '../../../../../../../src/shared/adapters/inbound/http/errors/http-error.filter.js';
import {
  httpStatusByErrorCode,
  retryAfterSeconds,
} from '../../../../../../../src/shared/adapters/inbound/http/errors/http-status-by-error-code.js';
import { InvalidRequestError } from '../../../../../../../src/shared/adapters/inbound/http/validation/invalid-request.error.js';
import { TemporarilyUnavailableError } from '../../../../../../../src/shared/application/errors/temporarily-unavailable.error.js';

class CodedError extends Error {
  constructor(readonly code: unknown) {
    super(`failure with ${String(code)}`);
  }
}

function filter(exception: unknown) {
  const captured: {
    status?: number;
    body?: unknown;
    headers: Record<string, string>;
  } = { headers: {} };
  const response = {
    setHeader: (name: string, value: string) => {
      captured.headers[name] = value;
    },
    status: (status: number) => {
      captured.status = status;

      return response;
    },
    json: (body: unknown) => {
      captured.body = body;

      return response;
    },
  };
  const host = {
    switchToHttp: () => ({ getResponse: () => response }),
  } as unknown as ArgumentsHost;

  new HttpErrorFilter().catch(exception, host);

  return captured;
}

const loggedErrors: unknown[] = [];

const recordingLogger: LoggerService = {
  log: () => undefined,
  warn: () => undefined,
  error: (message: unknown) => {
    loggedErrors.push(message);
  },
};

beforeAll(() => {
  Logger.overrideLogger(recordingLogger);
});

beforeEach(() => {
  loggedErrors.length = 0;
});

afterAll(() => {
  Logger.overrideLogger(['log', 'error', 'warn', 'debug', 'verbose', 'fatal']);
});

describe('HttpErrorFilter', () => {
  describe('errors with a stable code', () => {
    it.each(Object.entries(httpStatusByErrorCode))(
      'answers %s with status %i',
      (code, status) => {
        const result = filter(new CodedError(code));

        expect(result.status).toBe(status);
        expect(result.body).toEqual({
          code,
          message: `failure with ${code}`,
        });
      },
    );

    it('adds the invalid fields of a validation error', () => {
      const details = [{ field: 'money.amount', message: 'Required' }];

      const result = filter(new InvalidRequestError('Invalid body', details));

      expect(result.status).toBe(HttpStatus.BAD_REQUEST);
      expect(result.body).toEqual({
        code: 'INVALID_REQUEST',
        message: 'Invalid body',
        details,
      });
    });

    it('tells the caller when to retry a temporary failure', () => {
      const result = filter(
        new TemporarilyUnavailableError('database', new Error('down')),
      );

      expect(result.status).toBe(HttpStatus.SERVICE_UNAVAILABLE);
      expect(result.headers['Retry-After']).toBe(String(retryAfterSeconds));
      expect(result.body).toEqual({
        code: 'TEMPORARILY_UNAVAILABLE',
        message: 'The database is temporarily unavailable',
      });
    });

    it('does not ask for a retry on other failures', () => {
      expect(filter(new CodedError('WALLET_NOT_FOUND')).headers).toEqual({});
    });

    it('does not log an expected failure', () => {
      filter(new CodedError('WALLET_NOT_FOUND'));

      expect(loggedErrors).toEqual([]);
    });
  });

  describe('errors of the framework', () => {
    it('keeps the code an http error already has', () => {
      const result = filter(
        new UnauthorizedException({
          code: 'AUTH_UNAUTHENTICATED',
          message: 'Missing, invalid or expired credentials',
        }),
      );

      expect(result.status).toBe(HttpStatus.UNAUTHORIZED);
      expect(result.body).toEqual({
        code: 'AUTH_UNAUTHENTICATED',
        message: 'Missing, invalid or expired credentials',
      });
    });

    it('gives a code to an unknown route', () => {
      const result = filter(new NotFoundException('Cannot GET /nothing'));

      expect(result.status).toBe(HttpStatus.NOT_FOUND);
      expect(result.body).toEqual({
        code: 'ROUTE_NOT_FOUND',
        message: 'Cannot GET /nothing',
      });
    });

    it('gives a code to a body that is not json', () => {
      expect(filter(new BadRequestException('Bad json')).body).toEqual({
        code: 'INVALID_REQUEST',
        message: 'Bad json',
      });
    });

    it('uses a generic code for any other http status', () => {
      const result = filter(
        new HttpException('Teapot', HttpStatus.I_AM_A_TEAPOT),
      );

      expect(result.status).toBe(HttpStatus.I_AM_A_TEAPOT);
      expect(result.body).toEqual({ code: 'HTTP_ERROR', message: 'Teapot' });
    });
  });

  describe('unexpected errors', () => {
    it.each([
      ['an error without a code', new Error('database password is wrong')],
      [
        'a programming error',
        new InvalidTransactionStateError(
          'transaction-1',
          'PROCESSED',
          'FAILED',
        ),
      ],
      ['an error with a code that is not text', new CodedError(42)],
      ['something that is not an error', 'failure'],
    ])('hides the details of %s', (_description, exception) => {
      const result = filter(exception);

      expect(result.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
      expect(result.body).toEqual({
        code: 'INTERNAL_ERROR',
        message: 'Unexpected error',
      });
      expect(loggedErrors).toEqual([exception]);
    });
  });
});
