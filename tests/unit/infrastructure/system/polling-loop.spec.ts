import type { LoggerService } from '@nestjs/common';
import { describe, expect, it } from 'bun:test';
import { PollingLoop } from '../../../../infrastructure/system/polling-loop.js';

function recordingLogger(errors: string[]): LoggerService {
  return {
    log: () => undefined,
    warn: () => undefined,
    error: (message: unknown) => {
      errors.push(String(message));
    },
  };
}

async function waitUntil(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200 && !condition(); attempt += 1) {
    await Bun.sleep(5);
  }
}

describe('PollingLoop', () => {
  it('runs the task again right away while it finds work', async () => {
    let runs = 0;
    const loop = new PollingLoop(
      () => {
        runs += 1;

        return Promise.resolve(runs < 5);
      },
      {
        name: 'Test',
        idlePauseMilliseconds: 10_000,
        failurePauseMilliseconds: 10_000,
      },
      recordingLogger([]),
    );

    loop.start();
    await waitUntil(() => runs >= 5);
    await loop.stop();

    expect(runs).toBe(5);
  });

  it('pauses when there is no work and stops without waiting the whole pause', async () => {
    let runs = 0;
    const loop = new PollingLoop(
      () => {
        runs += 1;

        return Promise.resolve(false);
      },
      {
        name: 'Test',
        idlePauseMilliseconds: 60_000,
        failurePauseMilliseconds: 60_000,
      },
      recordingLogger([]),
    );

    loop.start();
    await waitUntil(() => runs === 1);

    const stoppingAt = Date.now();

    await loop.stop();

    expect(runs).toBe(1);
    expect(Date.now() - stoppingAt).toBeLessThan(1_000);
    expect(loop.isRunning).toBe(false);
  });

  it('logs a failure, pauses and keeps running', async () => {
    const errors: string[] = [];
    let runs = 0;
    const loop = new PollingLoop(
      () => {
        runs += 1;

        return runs === 1
          ? Promise.reject(new Error('database is down'))
          : Promise.resolve(false);
      },
      {
        name: 'Publisher',
        idlePauseMilliseconds: 60_000,
        failurePauseMilliseconds: 10,
      },
      recordingLogger(errors),
    );

    loop.start();
    await waitUntil(() => runs >= 2);
    await loop.stop();

    expect(errors).toEqual(['Publisher failed: Error: database is down']);
    expect(runs).toBe(2);
  });

  it('finishes the task in progress before stopping', async () => {
    let finished = false;
    let started = false;
    const loop = new PollingLoop(
      async () => {
        started = true;
        await Bun.sleep(50);
        finished = true;

        return false;
      },
      {
        name: 'Test',
        idlePauseMilliseconds: 60_000,
        failurePauseMilliseconds: 60_000,
      },
      recordingLogger([]),
    );

    loop.start();
    await waitUntil(() => started);
    await loop.stop();

    expect(finished).toBe(true);
  });

  it('starts only once and can be stopped through the module lifecycle', async () => {
    let runs = 0;
    const loop = new PollingLoop(
      () => {
        runs += 1;

        return Promise.resolve(false);
      },
      {
        name: 'Test',
        idlePauseMilliseconds: 60_000,
        failurePauseMilliseconds: 60_000,
      },
      recordingLogger([]),
    );

    loop.start();
    loop.start();
    await waitUntil(() => runs === 1);
    await loop.onModuleDestroy();

    expect(runs).toBe(1);
  });
});
