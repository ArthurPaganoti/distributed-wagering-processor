import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'bun:test';
import { SystemClock } from '../../../../infrastructure/system/system-clock.js';
import { SystemModule } from '../../../../infrastructure/system/system.module.js';
import { TimeOrderedIdentifierGenerator } from '../../../../infrastructure/system/time-ordered-identifier-generator.js';
import { ClockPort } from '../../../../src/shared/application/ports/clock.port.js';
import { IdentifierGeneratorPort } from '../../../../src/shared/application/ports/identifier-generator.port.js';

describe('SystemClock', () => {
  it('reads the current time', () => {
    const before = Date.now();

    const now = new SystemClock().now().getTime();

    expect(now).toBeGreaterThanOrEqual(before);
    expect(now).toBeLessThanOrEqual(Date.now());
  });
});

describe('TimeOrderedIdentifierGenerator', () => {
  const generator = new TimeOrderedIdentifierGenerator();

  it('generates version 7 uuids', () => {
    expect(generator.generate()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('never repeats an identifier', () => {
    const identifiers = new Set(
      Array.from({ length: 1_000 }, () => generator.generate()),
    );

    expect(identifiers.size).toBe(1_000);
  });

  it('generates identifiers in creation order', () => {
    const identifiers = Array.from({ length: 100 }, () => generator.generate());

    expect([...identifiers].sort()).toEqual(identifiers);
  });
});

describe('SystemModule', () => {
  it('provides the system clock and the identifier generator', async () => {
    const moduleReference = await Test.createTestingModule({
      imports: [SystemModule],
    }).compile();

    expect(moduleReference.get(ClockPort)).toBeInstanceOf(SystemClock);
    expect(moduleReference.get(IdentifierGeneratorPort)).toBeInstanceOf(
      TimeOrderedIdentifierGenerator,
    );
  });
});
