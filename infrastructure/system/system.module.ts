import { Module } from '@nestjs/common';
import { ClockPort } from '../../src/core/application/ports/clock.port.js';
import { IdentifierGeneratorPort } from '../../src/core/application/ports/identifier-generator.port.js';
import { SystemClock } from './system-clock.js';
import { TimeOrderedIdentifierGenerator } from './time-ordered-identifier-generator.js';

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
