import { describe, expect, it } from 'bun:test';
import { AsyncLogContext } from '../../../../infrastructure/observability/async-log-context.js';

describe('AsyncLogContext', () => {
  it('has no fields outside of a context', () => {
    expect(new AsyncLogContext().current()).toEqual({});
  });

  it('keeps the fields through asynchronous work and drops them afterwards', async () => {
    const logContext = new AsyncLogContext();

    const seen = await logContext.run(
      { correlationId: 'correlation-1' },
      async () => {
        await Bun.sleep(5);

        return logContext.current();
      },
    );

    expect(seen).toEqual({ correlationId: 'correlation-1' });
    expect(logContext.current()).toEqual({});
  });

  it('adds the fields of an inner context to the outer ones', () => {
    const logContext = new AsyncLogContext();

    const inner = logContext.run({ correlationId: 'correlation-1' }, () =>
      logContext.run({ walletId: 'wallet-1' }, () => logContext.current()),
    );

    expect(inner).toEqual({
      correlationId: 'correlation-1',
      walletId: 'wallet-1',
    });
  });

  it('keeps simultaneous contexts apart', async () => {
    const logContext = new AsyncLogContext();
    const inContext = (correlationId: string) =>
      logContext.run({ correlationId }, async () => {
        await Bun.sleep(5);

        return logContext.current().correlationId;
      });

    expect(
      await Promise.all([inContext('first'), inContext('second')]),
    ).toEqual(['first', 'second']);
  });
});
