import { AsyncLocalStorage } from 'node:async_hooks';
import {
  type LogContextFields,
  LogContextPort,
} from '../../src/shared/application/ports/log-context.port.js';

const noFields: LogContextFields = {};

export class AsyncLogContext extends LogContextPort {
  private readonly storage = new AsyncLocalStorage<LogContextFields>();

  run<Result>(fields: LogContextFields, work: () => Result): Result {
    return this.storage.run({ ...this.current(), ...fields }, work);
  }

  current(): LogContextFields {
    return this.storage.getStore() ?? noFields;
  }
}
