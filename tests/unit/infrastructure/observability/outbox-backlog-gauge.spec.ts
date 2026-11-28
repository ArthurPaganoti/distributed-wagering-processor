import type { MikroORM } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'bun:test';
import { Registry } from 'prom-client';
import {
  oldestPendingEventAgeMetricName,
  pendingEventsMetricName,
  registerOutboxBacklogGauges,
} from '../../../../infrastructure/observability/outbox-backlog-gauge.js';

function databaseAnswering(answers: (() => Promise<unknown>)[]): MikroORM {
  let call = 0;

  return {
    em: {
      fork: () => ({
        getConnection: () => ({
          execute: () => {
            const answer = answers[Math.min(call, answers.length - 1)];

            call += 1;

            return answer?.() ?? Promise.resolve([]);
          },
        }),
      }),
    },
  } as unknown as MikroORM;
}

async function gaugeValue(
  registry: Registry,
  metricName: string,
): Promise<number | undefined> {
  return (await registry.getSingleMetric(metricName)?.get())?.values[0]?.value;
}

describe('registerOutboxBacklogGauges', () => {
  it('keeps the last value when the database cannot answer, instead of failing the scrape', async () => {
    const registry = new Registry();
    const backlog = () =>
      Promise.resolve([{ pending: 3, oldest_age_seconds: 12.5 }]);
    const unreachable = () => Promise.reject(new Error('connection refused'));

    registerOutboxBacklogGauges(
      registry,
      databaseAnswering([backlog, backlog, unreachable, unreachable]),
    );

    expect(await gaugeValue(registry, pendingEventsMetricName)).toBe(3);
    expect(await gaugeValue(registry, oldestPendingEventAgeMetricName)).toBe(
      12.5,
    );
    expect(await gaugeValue(registry, pendingEventsMetricName)).toBe(3);
    expect(await gaugeValue(registry, oldestPendingEventAgeMetricName)).toBe(
      12.5,
    );
    expect(await registry.metrics()).toContain(`${pendingEventsMetricName} 3`);
  });

  it('reports zero age when nothing waits', async () => {
    const registry = new Registry();

    registerOutboxBacklogGauges(
      registry,
      databaseAnswering([
        () => Promise.resolve([{ pending: 0, oldest_age_seconds: null }]),
      ]),
    );

    expect(await gaugeValue(registry, oldestPendingEventAgeMetricName)).toBe(0);
  });
});
