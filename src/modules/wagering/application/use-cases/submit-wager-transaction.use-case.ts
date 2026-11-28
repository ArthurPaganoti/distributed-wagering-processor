import { ProviderMismatchError } from '../../../../core/application/errors/provider-mismatch.error.js';
import type { ClockPort } from '../../../../core/application/ports/clock.port.js';
import type { IdentifierGeneratorPort } from '../../../../core/application/ports/identifier-generator.port.js';
import type { Money } from '../../../../core/domain/money/money.js';
import { WalletNotFoundError } from '../../../wallet/application/errors/wallet-not-found.error.js';
import type { FailureCode } from '../../domain/failure-code.js';
import { WagerTransaction } from '../../domain/wager-transaction.js';
import type { WagerTransactionKind } from '../../domain/wager-transaction-kind.js';
import type { WagerTransactionStatus } from '../../domain/wager-transaction-status.js';
import { IdempotencyKeyConflictError } from '../errors/idempotency-key-conflict.error.js';
import { hashWagerTransactionPayload } from '../hash-wager-transaction-payload.js';
import type {
  WageringRepositories,
  WageringUnitOfWorkPort,
} from '../ports/wagering-unit-of-work.port.js';
import type { WagerTransactionProcessor } from '../services/wager-transaction-processor.js';

export interface SubmitWagerTransactionCommand {
  readonly idempotencyKey: string;
  readonly providerId: string;
  readonly externalTransactionId: string;
  readonly playerId: string;
  readonly walletId: string;
  readonly roundId: string;
  readonly gameId: string;
  readonly kind: WagerTransactionKind;
  readonly money: Money;
  readonly referenceExternalTransactionId: string | undefined;
  readonly authenticatedProviderId: string | undefined;
  readonly correlationId: string;
  readonly causationId: string | undefined;
}

export interface SubmitWagerTransactionResult {
  readonly transactionId: string;
  readonly status: WagerTransactionStatus;
  readonly balance: Money | undefined;
  readonly failureCode: FailureCode | undefined;
  readonly idempotentReplay: boolean;
}

export class SubmitWagerTransactionUseCase {
  constructor(
    private readonly unitOfWork: WageringUnitOfWorkPort,
    private readonly processor: WagerTransactionProcessor,
    private readonly clock: ClockPort,
    private readonly identifiers: IdentifierGeneratorPort,
  ) {}

  async execute(
    command: SubmitWagerTransactionCommand,
  ): Promise<SubmitWagerTransactionResult> {
    const { authenticatedProviderId, providerId } = command;
    if (
      authenticatedProviderId !== undefined &&
      authenticatedProviderId !== providerId
    ) {
      throw new ProviderMismatchError(authenticatedProviderId, providerId);
    }
    const candidate = WagerTransaction.create({
      id: this.identifiers.generate(),
      providerId,
      externalTransactionId: command.externalTransactionId,
      idempotencyKey: command.idempotencyKey,
      payloadHash: hashWagerTransactionPayload(command),
      walletId: command.walletId,
      playerId: command.playerId,
      roundId: command.roundId,
      gameId: command.gameId,
      kind: command.kind,
      money: command.money,
      referenceExternalTransactionId: command.referenceExternalTransactionId,
      createdAt: this.clock.now(),
    });
    return this.unitOfWork.run(async (repositories) => {
      const wallet = await repositories.wallets.findForUpdate(
        candidate.walletId,
      );
      if (wallet === undefined) {
        await this.assertKeyIsFree(candidate, repositories);
        throw new WalletNotFoundError(candidate.walletId);
      }
      if (!(await repositories.wagerTransactions.claim(candidate))) {
        return this.replay(candidate, repositories);
      }
      await this.processor.process(candidate, wallet, repositories, {
        correlationId: command.correlationId,
        causationId: command.causationId,
      });
      return SubmitWagerTransactionUseCase.resultOf(candidate, false);
    });
  }

  private async assertKeyIsFree(
    candidate: WagerTransaction,
    repositories: WageringRepositories,
  ): Promise<void> {
    const existing = await repositories.wagerTransactions.findByIdempotencyKey(
      candidate.providerId,
      candidate.idempotencyKey,
    );
    if (existing !== undefined) {
      throw new IdempotencyKeyConflictError(
        candidate.providerId,
        candidate.idempotencyKey,
      );
    }
  }

  private async replay(
    candidate: WagerTransaction,
    repositories: WageringRepositories,
  ): Promise<SubmitWagerTransactionResult> {
    const existing = await repositories.wagerTransactions.findByIdempotencyKey(
      candidate.providerId,
      candidate.idempotencyKey,
    );
    if (
      existing === undefined ||
      !existing.matchesPayload(candidate.payloadHash)
    ) {
      throw new IdempotencyKeyConflictError(
        candidate.providerId,
        candidate.idempotencyKey,
      );
    }
    return SubmitWagerTransactionUseCase.resultOf(existing, true);
  }

  private static resultOf(
    transaction: WagerTransaction,
    idempotentReplay: boolean,
  ): SubmitWagerTransactionResult {
    return {
      transactionId: transaction.id,
      status: transaction.status,
      balance: transaction.observedBalance,
      failureCode: transaction.failureCode,
      idempotentReplay,
    };
  }
}
