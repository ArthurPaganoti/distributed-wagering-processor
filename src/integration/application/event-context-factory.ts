import type { IdentifierGeneratorPort } from '../../shared/application/ports/identifier-generator.port.js';
import type { EventContext } from '../contracts/integration-event.js';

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
