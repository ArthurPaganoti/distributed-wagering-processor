import type { MikroORM } from '@mikro-orm/postgresql';
import { Gauge, type Registry } from 'prom-client';

export const oldestPendingEventAgeMetricName =
  'outbox_oldest_pending_event_age_seconds';
export const pendingEventsMetricName = 'outbox_pending_events';

interface OutboxBacklogRow {
  readonly pending: number;
  readonly oldest_age_seconds: number | null;
}

const outboxBacklogSql = `
  SELECT
    count(*)::int AS pending,
    EXTRACT(EPOCH FROM now() - min(occurred_at))::float8 AS oldest_age_seconds
  FROM outbox_messages
  WHERE published_at IS NULL
`;

const nothingWaiting = 0;

export function registerOutboxBacklogGauges(
  registry: Registry,
  objectRelationalMapper: MikroORM,
): void {
  const readBacklog = async (): Promise<OutboxBacklogRow | undefined> => {
    try {
      const [row] = await objectRelationalMapper.em
        .fork()
        .getConnection()
        .execute<OutboxBacklogRow[]>(outboxBacklogSql);

      return row;
    } catch {
      return undefined;
    }
  };

  new Gauge({
    name: pendingEventsMetricName,
    help: 'Events recorded in the outbox and not published yet',
    registers: [registry],
    async collect() {
      const backlog = await readBacklog();

      if (backlog !== undefined) {
        this.set(backlog.pending);
      }
    },
  });
  new Gauge({
    name: oldestPendingEventAgeMetricName,
    help: 'Age of the oldest event still waiting in the outbox, zero when nothing waits',
    registers: [registry],
    async collect() {
      const backlog = await readBacklog();

      if (backlog !== undefined) {
        this.set(backlog.oldest_age_seconds ?? nothingWaiting);
      }
    },
  });
}
