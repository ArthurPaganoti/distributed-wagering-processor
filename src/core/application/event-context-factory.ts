import type { EventContext } from '../domain/events/integration-event.js';
import type { IdentifierGeneratorPort } from './ports/identifier-generator.port.js';

export interface EventOrigin {
  readonly correlationId: string;
  readonly causationId: string | undefined;
}

export function eventContextFactory(
  identifiers: IdentifierGeneratorPort,
  origin: EventOrigin,
  occurredAt: Date,
): () => EventContext {
  return () => ({
    eventId: identifiers.generate(),
    correlationId: origin.correlationId,
    causationId: origin.causationId,
    occurredAt,
  });
}
