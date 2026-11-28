import {
  completeDelivery,
  receiveDelivery,
} from '../../../../../integration/application/queue-delivery.js';
import type { ClockPort } from '../../../../../shared/application/ports/clock.port.js';
import type { IdentifierGeneratorPort } from '../../../../../shared/application/ports/identifier-generator.port.js';
import { InfrastructureFailureCode } from '../../../domain/value-objects/failure-code.js';
import type { WageringUnitOfWorkPort } from '../../ports/wagering-unit-of-work.port.js';
import { wagerTransactionFromCommand } from '../../wager-transaction-from-command.js';
import type { SubmitWagerTransactionCommand } from '../submit-wager-transaction/submit-wager-transaction.use-case.js';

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
