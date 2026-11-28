import type { Provider } from '@nestjs/common';
import { ClockPort } from '../../shared/application/ports/clock.port.js';
import { IdentifierGeneratorPort } from '../../shared/application/ports/identifier-generator.port.js';
import { TelemetryPort } from '../../shared/application/ports/telemetry.port.js';
import { WageringUnitOfWorkPort } from './application/ports/wagering-unit-of-work.port.js';
import { WagerTransactionProcessor } from './application/services/wager-transaction-processor.js';
import { RecordWagerTransactionFailureUseCase } from './application/use-cases/record-wager-transaction-failure/record-wager-transaction-failure.use-case.js';
import { SubmitWagerTransactionUseCase } from './application/use-cases/submit-wager-transaction/submit-wager-transaction.use-case.js';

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
