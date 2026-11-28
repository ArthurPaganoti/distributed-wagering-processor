export interface LogContextFields {
  readonly correlationId?: string;
  readonly messageId?: string;
  readonly providerId?: string;
  readonly transactionId?: string;
  readonly walletId?: string;
}

export abstract class LogContextPort {
  abstract run<Result>(fields: LogContextFields, work: () => Result): Result;
}
