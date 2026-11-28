import type { ClockPort } from '../../../../core/application/ports/clock.port.js';
import type { IdentifierGeneratorPort } from '../../../../core/application/ports/identifier-generator.port.js';
import {
  completeDelivery,
  receiveDelivery,
} from '../../../../core/application/queue-delivery.js';
import { InfrastructureFailureCode } from '../../domain/failure-code.js';
import type { WageringUnitOfWorkPort } from '../ports/wagering-unit-of-work.port.js';
import { wagerTransactionFromCommand } from '../wager-transaction-from-command.js';
import type { SubmitWagerTransactionCommand } from './submit-wager-transaction.use-case.js';

export const FailureRecording = {
  Recorded: 'RECORDED',
  AlreadyReceived: 'ALREADY_RECEIVED',
  TransactionAlreadyExists: 'TRANSACTION_ALREADY_EXISTS',
} as const;

export type FailureRecording =
  (typeof FailureRecording)[keyof typeof FailureRecording];

export class RecordWagerTransactionFailureUseCase {
  constructor(
    private readonly unitOfWork: WageringUnitOfWorkPort,
    private readonly clock: ClockPort,
    private readonly identifiers: IdentifierGeneratorPort,
  ) {}

  async execute(
    command: SubmitWagerTransactionCommand,
  ): Promise<FailureRecording> {
    const failedAt = this.clock.now();
    const transaction = wagerTransactionFromCommand(
      command,
      this.identifiers.generate(),
      failedAt,
    );

    transaction.fail(InfrastructureFailureCode.ProcessingFailed);

    return this.unitOfWork.run(async (repositories) => {
      const reception = await receiveDelivery(
        command.delivery,
        failedAt,
        repositories.inbox,
      );

      if (reception.isRedelivery) {
        return FailureRecording.AlreadyReceived;
      }

      const wasClaimed =
        await repositories.wagerTransactions.claim(transaction);

      await completeDelivery(
        reception.inboxMessage,
        failedAt,
        repositories.inbox,
      );

      if (!wasClaimed) {
        return FailureRecording.TransactionAlreadyExists;
      }

      await repositories.wagerTransactions.makeWaitingReferencesDue(
        transaction,
      );

      return FailureRecording.Recorded;
    });
  }
}
