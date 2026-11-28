import type { Provider } from '@nestjs/common';
import { ClockPort } from './core/application/ports/clock.port.js';
import { IdentifierGeneratorPort } from './core/application/ports/identifier-generator.port.js';
import { TelemetryPort } from './core/application/ports/telemetry.port.js';
import { WageringUnitOfWorkPort } from './modules/wagering/application/ports/wagering-unit-of-work.port.js';
import { WagerTransactionProcessor } from './modules/wagering/application/services/wager-transaction-processor.js';
import { RecordWagerTransactionFailureUseCase } from './modules/wagering/application/use-cases/record-wager-transaction-failure.use-case.js';
import { SubmitWagerTransactionUseCase } from './modules/wagering/application/use-cases/submit-wager-transaction.use-case.js';

export const wagerSubmissionProviders: Provider[] = [
  {
    provide: WagerTransactionProcessor,
    inject: [ClockPort, IdentifierGeneratorPort],
    useFactory: (clock: ClockPort, identifiers: IdentifierGeneratorPort) =>
      new WagerTransactionProcessor(clock, identifiers),
  },
  {
    provide: SubmitWagerTransactionUseCase,
    inject: [
      WageringUnitOfWorkPort,
      WagerTransactionProcessor,
      ClockPort,
      IdentifierGeneratorPort,
      TelemetryPort,
    ],
    useFactory: (
      unitOfWork: WageringUnitOfWorkPort,
      processor: WagerTransactionProcessor,
      clock: ClockPort,
      identifiers: IdentifierGeneratorPort,
      telemetry: TelemetryPort,
    ) =>
      new SubmitWagerTransactionUseCase(
        unitOfWork,
        processor,
        clock,
        identifiers,
        telemetry,
      ),
  },
  {
    provide: RecordWagerTransactionFailureUseCase,
    inject: [WageringUnitOfWorkPort, ClockPort, IdentifierGeneratorPort],
    useFactory: (
      unitOfWork: WageringUnitOfWorkPort,
      clock: ClockPort,
      identifiers: IdentifierGeneratorPort,
    ) =>
      new RecordWagerTransactionFailureUseCase(unitOfWork, clock, identifiers),
  },
];
