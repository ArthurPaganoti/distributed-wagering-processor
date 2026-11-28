import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'bun:test';
import { Registry } from 'prom-client';
import {
  oldestPendingEventAgeMetricName,
  pendingEventsMetricName,
  registerOutboxBacklogGauges,
} from '../../../infrastructure/observability/outbox-backlog-gauge.js';
import {
  type EventContext,
  IntegrationEvent,
} from '../../../src/integration/contracts/integration-event.js';
import { OutboxMessage } from '../../../src/integration/domain/outbox/outbox-message.js';
import { WageringTestApplication } from '../../support/wagering-test-application.js';

class SomethingHappened extends IntegrationEvent<{
  readonly sequence: number;
}> {
  readonly eventType = 'SomethingHappened';
  readonly version = 1;

  static at(occurredAt: Date): SomethingHappened {
    const context: EventContext = {
      eventId: crypto.randomUUID(),
      correlationId: 'correlation-1',
      occurredAt,
    };

    return new SomethingHappened({
      ...context,
      aggregateId: crypto.randomUUID(),
      data: { sequence: 1 },
    });
  }
}

const tenMinutesInMilliseconds = 600_000;
const toleranceInSeconds = 30;

let application: WageringTestApplication;
let registry: Registry;

beforeAll(async () => {
  application = await WageringTestApplication.start();
});

afterAll(async () => {
  await application.stop();
});

beforeEach(async () => {
  await application.inspector.query(
    'UPDATE outbox_messages SET published_at = now() WHERE published_at IS NULL',
  );
  registry = new Registry();
  registerOutboxBacklogGauges(registry, application.objectRelationalMapper);
});

async function gaugeValue(metricName: string): Promise<number | undefined> {
  return (await registry.getSingleMetric(metricName)?.get())?.values[0]?.value;
}

describe('Outbox backlog gauges against PostgreSQL', () => {
  it('reports nothing waiting when every event was published', async () => {
    expect(await gaugeValue(pendingEventsMetricName)).toBe(0);
    expect(await gaugeValue(oldestPendingEventAgeMetricName)).toBe(0);
  });

  it('reports how many events wait and the age of the oldest one', async () => {
    const tenMinutesAgo = new Date(Date.now() - tenMinutesInMilliseconds);

    await application.unitOfWork.run((repositories) =>
      repositories.outbox.add([
        OutboxMessage.enqueue(SomethingHappened.at(tenMinutesAgo)),
        OutboxMessage.enqueue(SomethingHappened.at(new Date())),
      ]),
    );

    const age = await gaugeValue(oldestPendingEventAgeMetricName);

    expect(await gaugeValue(pendingEventsMetricName)).toBe(2);
    expect(age).toBeGreaterThan(600 - toleranceInSeconds);
    expect(age).toBeLessThan(600 + toleranceInSeconds);
  });

  it('shows the metrics in the prometheus text format', async () => {
    const text = await registry.metrics();

    expect(text).toContain(`# TYPE ${pendingEventsMetricName} gauge`);
    expect(text).toContain(`# TYPE ${oldestPendingEventAgeMetricName} gauge`);
  });
});
