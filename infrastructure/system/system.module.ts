import { Global, Module } from '@nestjs/common';
import { ClockPort } from '../../src/shared/application/ports/clock.port.js';
import { IdentifierGeneratorPort } from '../../src/shared/application/ports/identifier-generator.port.js';
import { SystemClock } from './system-clock.js';
import { TimeOrderedIdentifierGenerator } from './time-ordered-identifier-generator.js';

@Global()
@Module({
  providers: [
    { provide: ClockPort, useClass: SystemClock },
    {
      provide: IdentifierGeneratorPort,
      useClass: TimeOrderedIdentifierGenerator,
    },
  ],
  exports: [ClockPort, IdentifierGeneratorPort],
})
export class SystemModule {}
