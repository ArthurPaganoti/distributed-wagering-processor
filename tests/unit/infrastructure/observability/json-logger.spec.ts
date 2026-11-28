import { beforeEach, describe, expect, it } from 'bun:test';
import {
  JsonLogger,
  type LogLevel,
} from '../../../../infrastructure/observability/json-logger.js';
import type { LogContextFields } from '../../../../src/shared/application/ports/log-context.port.js';

let lines: Record<string, unknown>[];
let contextFields: LogContextFields;

function logger(level: LogLevel = 'trace'): JsonLogger {
  return new JsonLogger(level, { current: () => contextFields }, (line) => {
    lines.push(JSON.parse(line) as Record<string, unknown>);
  });
}

beforeEach(() => {
  lines = [];
  contextFields = {};
});

describe('JsonLogger', () => {
  it('writes one json line with the time, the level, the context and the message', () => {
    logger().log('Started', 'Worker');

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      level: 'info',
      context: 'Worker',
      message: 'Started',
    });
    expect(Number.isNaN(Date.parse(String(lines[0]?.['time'])))).toBe(false);
  });

  it.each([
    ['fatal', 'fatal'],
    ['error', 'error'],
    ['warn', 'warn'],
    ['log', 'info'],
    ['debug', 'debug'],
    ['verbose', 'trace'],
  ] as const)('writes %s as the %s level', (method, level) => {
    logger()[method]('Something');

    expect(lines[0]?.['level']).toBe(level);
  });

  it('leaves out what is below the configured level', () => {
    const warnings = logger('warn');

    warnings.log('Ignored');
    warnings.debug('Ignored');
    warnings.warn('Kept');
    warnings.error('Kept');

    expect(lines.map((line) => line['level'])).toEqual(['warn', 'error']);
    expect(warnings.isEnabled('info')).toBe(false);
    expect(warnings.isEnabled('fatal')).toBe(true);
  });

  it('adds the fields of the current log context', () => {
    contextFields = { correlationId: 'correlation-1', messageId: 'message-1' };

    logger().log('Inside a request');

    expect(lines[0]).toMatchObject({
      correlationId: 'correlation-1',
      messageId: 'message-1',
    });
  });

  it('keeps only the known fields of a structured message, so payloads and amounts never reach the log', () => {
    logger().log(
      {
        message: 'Wager transaction submitted',
        transactionId: 'transaction-1',
        walletId: 'wallet-1',
        providerId: 'provider-a',
        status: 'PROCESSED',
        durationMilliseconds: 12,
        money: { amount: '25.00', currency: 'BRL' },
        body: '{"secret":true}',
        authorization: 'Bearer token',
      },
      'Telemetry',
    );

    expect(lines[0]).toEqual({
      time: lines[0]?.['time'],
      level: 'info',
      context: 'Telemetry',
      message: 'Wager transaction submitted',
      transactionId: 'transaction-1',
      walletId: 'wallet-1',
      providerId: 'provider-a',
      status: 'PROCESSED',
      durationMilliseconds: 12,
    });
  });

  it('lets a structured message override a field of the context', () => {
    contextFields = { walletId: 'from-context' };

    logger().log({ message: 'Moved', walletId: 'from-message' });

    expect(lines[0]?.['walletId']).toBe('from-message');
  });

  it('writes the stack of an error, and only on the error levels', () => {
    const failure = new Error('database is down');

    logger().error(failure, 'Poller');
    logger().error('Failed', 'stack line', 'Poller');
    logger().log({ message: 'Fine' }, 'Telemetry', 'Telemetry');

    expect(lines[0]).toMatchObject({
      message: 'database is down',
      context: 'Poller',
    });
    expect(String(lines[0]?.['stack'])).toContain('database is down');
    expect(lines[1]).toMatchObject({ message: 'Failed', stack: 'stack line' });
    expect(lines[2]?.['stack']).toBeUndefined();
  });

  it('writes a message without context', () => {
    logger().warn('Alone');

    expect(lines[0]?.['context']).toBeUndefined();
    expect(lines[0]?.['message']).toBe('Alone');
  });
});
