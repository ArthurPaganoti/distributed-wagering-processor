import { IdentifierGeneratorPort } from '../../src/shared/application/ports/identifier-generator.port.js';

export class TimeOrderedIdentifierGenerator extends IdentifierGeneratorPort {
  generate(): string {
    return Bun.randomUUIDv7();
  }
}
