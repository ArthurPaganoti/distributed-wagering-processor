import type { LoggerService } from '@nestjs/common';
import type { LogContextFields } from '../../src/shared/application/ports/log-context.port.js';

export type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';

export const loggedFieldNames: readonly string[] = [
  'correlationId',
  'messageId',
  'queueMessageId',
  'transactionId',
  'walletId',
  'providerId',
  'kind',
  'status',
  'failureCode',
  'channel',
  'duplicate',
  'durationMilliseconds',
  'reason',
  'source',
  'count',
  'method',
  'path',
  'statusCode',
];

const levelsWithStack: ReadonlySet<LogLevel> = new Set(['fatal', 'error']);

const levelRanks: Readonly<Record<LogLevel, number>> = {
  fatal: 0,
  error: 1,
  warn: 2,
  info: 3,
  debug: 4,
  trace: 5,
};

export interface LogContextReader {
  current(): LogContextFields;
}

export type LogLineWriter = (line: string) => void;

const writeToStandardOutput: LogLineWriter = (line) => {
  process.stdout.write(line);
};

type LogFields = Record<string, unknown>;

function allowedFieldsOf(source: object): LogFields {
  return Object.fromEntries(
    Object.entries(source).filter(
      ([name, value]) => loggedFieldNames.includes(name) && value !== undefined,
    ),
  );
}

function textOf(message: unknown): string {
  if (message instanceof Error) {
    return message.message;
  }

  if (typeof message === 'object' && message !== null && 'message' in message) {
    return String(message.message);
  }

  return String(message);
}

function fieldsOf(message: unknown): LogFields {
  const isFieldBag =
    typeof message === 'object' &&
    message !== null &&
    !(message instanceof Error);

  return isFieldBag ? allowedFieldsOf(message) : {};
}

function stackOf(
  message: unknown,
  optionalParameters: unknown[],
): string | undefined {
  if (message instanceof Error) {
    return message.stack;
  }

  const [stack] = optionalParameters;
  const hasStackAndContext = optionalParameters.length > 1;

  return hasStackAndContext && typeof stack === 'string' ? stack : undefined;
}

function contextNameOf(optionalParameters: unknown[]): string | undefined {
  const contextName = optionalParameters.at(-1);

  return typeof contextName === 'string' ? contextName : undefined;
}

export class JsonLogger implements LoggerService {
  constructor(
    private readonly level: LogLevel,
    private readonly logContext: LogContextReader,
    private readonly write: LogLineWriter = writeToStandardOutput,
  ) {}

  fatal(message: unknown, ...optionalParameters: unknown[]): void {
    this.emit('fatal', message, optionalParameters);
  }

  error(message: unknown, ...optionalParameters: unknown[]): void {
    this.emit('error', message, optionalParameters);
  }

  warn(message: unknown, ...optionalParameters: unknown[]): void {
    this.emit('warn', message, optionalParameters);
  }

  log(message: unknown, ...optionalParameters: unknown[]): void {
    this.emit('info', message, optionalParameters);
  }

  debug(message: unknown, ...optionalParameters: unknown[]): void {
    this.emit('debug', message, optionalParameters);
  }

  verbose(message: unknown, ...optionalParameters: unknown[]): void {
    this.emit('trace', message, optionalParameters);
  }

  isEnabled(level: LogLevel): boolean {
    return levelRanks[level] <= levelRanks[this.level];
  }

  private emit(
    level: LogLevel,
    message: unknown,
    optionalParameters: unknown[],
  ): void {
    if (!this.isEnabled(level)) {
      return;
    }

    const entry: LogFields = {
      time: new Date().toISOString(),
      level,
      context: contextNameOf(optionalParameters),
      ...allowedFieldsOf(this.logContext.current()),
      ...fieldsOf(message),
      message: textOf(message),
    };
    const stack = levelsWithStack.has(level)
      ? stackOf(message, optionalParameters)
      : undefined;

    if (stack !== undefined) {
      this.write(`${JSON.stringify({ ...entry, stack })}\n`);

      return;
    }

    this.write(`${JSON.stringify(entry)}\n`);
  }
}
