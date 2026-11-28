import { ClockPort } from '../../src/core/application/ports/clock.port.js';

export class SystemClock extends ClockPort {
  now(): Date {
    return new Date();
  }
}
