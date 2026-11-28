import {
  copyDate,
  copyOptionalDate,
} from '../../../../shared/domain/dates/copy-date.js';
import type { Money } from '../../../../shared/domain/money/money.js';
import { exponentialBackoffDelay } from '../../../../shared/domain/retry/exponential-backoff.js';
import { LedgerDirection } from '../../../wallet/domain/value-objects/ledger-direction.js';
import { InvalidTransactionAmountError } from '../errors/invalid-transaction-amount.error.js';
import { InvalidTransactionStateError } from '../errors/invalid-transaction-state.error.js';
import { KindNotSubmittableError } from '../errors/kind-not-submittable.error.js';
import { NoLedgerEffectError } from '../errors/no-ledger-effect.error.js';
import { NotWaitingForReferenceError } from '../errors/not-waiting-for-reference.error.js';
import { ReferenceNotAllowedError } from '../errors/reference-not-allowed.error.js';
import { ReferenceRequiredError } from '../errors/reference-required.error.js';
import { ReservedProviderError } from '../errors/reserved-provider.error.js';
import {
  type ReferenceEvaluation,
  ReferenceOutcome,
} from '../services/reference-evaluation.js';
import type { ReferenceRetryPolicy } from '../services/reference-retry-policy.js';
import {
  LedgerEffect,
  ReferenceRequirement,
  type WagerTransactionKindPolicy,
  wagerTransactionKindPolicies,
} from '../services/wager-transaction-kind-policy.js';
import {
  type FailureCode,
  type InfrastructureFailureCode,
  RejectionCode,
} from '../value-objects/failure-code.js';
import { WagerTransactionKind } from '../value-objects/wager-transaction-kind.js';
import type { WagerTransactionPayload } from '../value-objects/wager-transaction-payload.js';
import {
  allowedStatusTransitions,
  WagerTransactionStatus,
} from '../value-objects/wager-transaction-status.js';

export const internalProviderId = 'internal';
export const openingIdentifierPrefix = 'opening:';

export interface OpeningPayloadProps {
  readonly walletId: string;
  readonly playerId: string;
  readonly money: Money;
}

export function describeOpeningPayload(
  props: OpeningPayloadProps,
): WagerTransactionPayload {
  const openingIdentifier = `${openingIdentifierPrefix}${props.walletId}`;

  return {
    providerId: internalProviderId,
    externalTransactionId: openingIdentifier,
    playerId: props.playerId,
    walletId: props.walletId,
    roundId: openingIdentifier,
    gameId: openingIdentifier,
    kind: WagerTransactionKind.Opening,
    money: props.money,
    referenceExternalTransactionId: undefined,
  };
}

export interface CreateWagerTransactionProps {
  readonly id: string;
  readonly providerId: string;
  readonly externalTransactionId: string;
  readonly idempotencyKey: string;
  readonly payloadHash: string;
  readonly walletId: string;
  readonly playerId: string;
  readonly roundId: string;
  readonly gameId: string;
  readonly kind: WagerTransactionKind;
  readonly money: Money;
  readonly referenceExternalTransactionId: string | undefined;
  readonly createdAt: Date;
}

export interface CreateOpeningTransactionProps extends OpeningPayloadProps {
  readonly id: string;
  readonly payloadHash: string;
  readonly createdAt: Date;
}

export interface WagerTransactionState extends CreateWagerTransactionProps {
  readonly status: WagerTransactionStatus;
  readonly referenceTransactionId: string | undefined;
  readonly failureCode: FailureCode | undefined;
  readonly observedBalance: Money | undefined;
  readonly processedAt: Date | undefined;
  readonly referenceAttempts: number;
  readonly nextReferenceAttemptAt: Date | undefined;
}

export interface MissingReferenceAttempt {
  readonly attemptedAt: Date;
  readonly reference: WagerTransaction | undefined;
  readonly observedBalance: Money;
  readonly policy: ReferenceRetryPolicy;
}

export interface ProcessingOutcome {
  readonly referenceTransactionId: string | undefined;
  readonly observedBalance: Money;
  readonly processedAt: Date;
}

const inverseDirections: Readonly<Record<LedgerDirection, LedgerDirection>> = {
  [LedgerDirection.Debit]: LedgerDirection.Credit,
  [LedgerDirection.Credit]: LedgerDirection.Debit,
};

export class WagerTransaction {
  readonly id: string;
  readonly providerId: string;
  readonly externalTransactionId: string;
  readonly idempotencyKey: string;
  readonly payloadHash: string;
  readonly walletId: string;
  readonly playerId: string;
  readonly roundId: string;
  readonly gameId: string;
  readonly kind: WagerTransactionKind;
  readonly money: Money;
  readonly referenceExternalTransactionId: string | undefined;
  readonly createdAt: Date;
  private currentStatus: WagerTransactionStatus;
  private resolvedReferenceTransactionId: string | undefined;
  private recordedFailureCode: FailureCode | undefined;
  private recordedObservedBalance: Money | undefined;
  private recordedProcessedAt: Date | undefined;
  private recordedReferenceAttempts: number;
  private scheduledReferenceAttemptAt: Date | undefined;

  private constructor(state: WagerTransactionState) {
    this.id = state.id;
    this.providerId = state.providerId;
    this.externalTransactionId = state.externalTransactionId;
    this.idempotencyKey = state.idempotencyKey;
    this.payloadHash = state.payloadHash;
    this.walletId = state.walletId;
    this.playerId = state.playerId;
    this.roundId = state.roundId;
    this.gameId = state.gameId;
    this.kind = state.kind;
    this.money = state.money;
    this.referenceExternalTransactionId = state.referenceExternalTransactionId;
    this.createdAt = copyDate(state.createdAt);
    this.currentStatus = state.status;
    this.resolvedReferenceTransactionId = state.referenceTransactionId;
    this.recordedFailureCode = state.failureCode;
    this.recordedObservedBalance = state.observedBalance;
    this.recordedProcessedAt = copyOptionalDate(state.processedAt);
    this.recordedReferenceAttempts = state.referenceAttempts;
    this.scheduledReferenceAttemptAt = copyOptionalDate(
      state.nextReferenceAttemptAt,
    );
  }

  static create(props: CreateWagerTransactionProps): WagerTransaction {
    const policy = wagerTransactionKindPolicies[props.kind];

    if (!policy.submittable) {
      throw new KindNotSubmittableError(props.kind);
    }

    if (props.providerId === internalProviderId) {
      throw new ReservedProviderError(props.providerId);
    }

    WagerTransaction.assertAmount(props.kind, props.money, policy);
    WagerTransaction.assertReference(
      props.kind,
      props.referenceExternalTransactionId,
      policy,
    );

    return WagerTransaction.pending(props);
  }

  static createOpening(props: CreateOpeningTransactionProps): WagerTransaction {
    const payload = describeOpeningPayload(props);

    WagerTransaction.assertAmount(
      payload.kind,
      payload.money,
      wagerTransactionKindPolicies[payload.kind],
    );

    return WagerTransaction.pending({
      ...payload,
      id: props.id,
      idempotencyKey: payload.externalTransactionId,
      payloadHash: props.payloadHash,
      createdAt: props.createdAt,
    });
  }

  static rehydrate(state: WagerTransactionState): WagerTransaction {
    return new WagerTransaction(state);
  }

  get status(): WagerTransactionStatus {
    return this.currentStatus;
  }

  get referenceTransactionId(): string | undefined {
    return this.resolvedReferenceTransactionId;
  }

  get failureCode(): FailureCode | undefined {
    return this.recordedFailureCode;
  }

  get observedBalance(): Money | undefined {
    return this.recordedObservedBalance;
  }

  get processedAt(): Date | undefined {
    return copyOptionalDate(this.recordedProcessedAt);
  }

  get referenceAttempts(): number {
    return this.recordedReferenceAttempts;
  }

  get nextReferenceAttemptAt(): Date | undefined {
    return copyOptionalDate(this.scheduledReferenceAttemptAt);
  }

  markProcessed(outcome: ProcessingOutcome): void {
    const { referenceTransactionId } = outcome;

    const isMissingResolvedReference =
      this.requiresReference() && referenceTransactionId === undefined;

    if (isMissingResolvedReference) {
      throw new ReferenceRequiredError(this.kind);
    }

    const resolvesAnUnexpectedReference =
      this.referenceExternalTransactionId === undefined &&
      referenceTransactionId !== undefined;

    if (resolvesAnUnexpectedReference) {
      throw new ReferenceNotAllowedError(this.kind);
    }

    this.transitionTo(WagerTransactionStatus.Processed);

    this.resolvedReferenceTransactionId = referenceTransactionId;
    this.recordedObservedBalance = outcome.observedBalance;
    this.recordedProcessedAt = copyDate(outcome.processedAt);
  }

  markPendingReference(): void {
    if (this.referenceExternalTransactionId === undefined) {
      throw new ReferenceRequiredError(this.kind);
    }

    this.transitionTo(WagerTransactionStatus.PendingReference);
  }

  recordMissingReference(attempt: MissingReferenceAttempt): void {
    if (this.currentStatus !== WagerTransactionStatus.PendingReference) {
      throw new NotWaitingForReferenceError(this.id, this.currentStatus);
    }

    this.recordedReferenceAttempts += 1;

    const hasExhaustedTheAttempts =
      this.recordedReferenceAttempts >= attempt.policy.maximumAttempts;

    if (hasExhaustedTheAttempts) {
      const rejectionCode =
        attempt.reference === undefined
          ? RejectionCode.ReferenceNotFound
          : RejectionCode.ReferenceNotProcessed;

      this.reject(rejectionCode, attempt.observedBalance);

      return;
    }

    const delayMilliseconds = exponentialBackoffDelay(
      attempt.policy.backoff,
      this.recordedReferenceAttempts,
    );

    this.scheduledReferenceAttemptAt = new Date(
      attempt.attemptedAt.getTime() + delayMilliseconds,
    );
  }

  reject(rejectionCode: RejectionCode, observedBalance?: Money): void {
    this.transitionTo(WagerTransactionStatus.Rejected);

    this.recordedFailureCode = rejectionCode;
    this.recordedObservedBalance = observedBalance;
  }

  fail(failureCode: InfrastructureFailureCode): void {
    this.transitionTo(WagerTransactionStatus.Failed);

    this.recordedFailureCode = failureCode;
  }

  isTerminal(): boolean {
    return allowedStatusTransitions[this.currentStatus].length === 0;
  }

  affectsBalance(): boolean {
    return this.policy().ledgerEffect !== LedgerEffect.None;
  }

  requiresReference(): boolean {
    return this.policy().referenceRequirement === ReferenceRequirement.Required;
  }

  isReversal(): boolean {
    return this.policy().reversal;
  }

  matchesPayload(payloadHash: string): boolean {
    return this.payloadHash === payloadHash;
  }

  ledgerDirectionFor(reference?: WagerTransaction): LedgerDirection {
    switch (this.policy().ledgerEffect) {
      case LedgerEffect.Debit:
        return LedgerDirection.Debit;

      case LedgerEffect.Credit:
        return LedgerDirection.Credit;

      case LedgerEffect.None:
        throw new NoLedgerEffectError(this.kind);

      case LedgerEffect.InverseOfReference:
        if (reference === undefined) {
          throw new ReferenceRequiredError(this.kind);
        }

        return inverseDirections[reference.ledgerDirectionFor()];
    }
  }

  evaluateReference(reference: WagerTransaction): ReferenceEvaluation {
    const policy = this.policy();

    if (!this.belongsToTheSameRoundAs(reference)) {
      return WagerTransaction.rejectedEvaluation(
        RejectionCode.ReferenceMismatch,
      );
    }

    if (!policy.allowedReferenceKinds.includes(reference.kind)) {
      return WagerTransaction.rejectedEvaluation(
        RejectionCode.InvalidReferenceKind,
      );
    }

    if (reference.money.currency !== this.money.currency) {
      return WagerTransaction.rejectedEvaluation(
        RejectionCode.CurrencyMismatch,
      );
    }

    const reversesAnotherAmount =
      this.isReversal() && !reference.money.equals(this.money);

    if (reversesAnotherAmount) {
      return WagerTransaction.rejectedEvaluation(RejectionCode.AmountMismatch);
    }

    if (reference.status === WagerTransactionStatus.Processed) {
      return { outcome: ReferenceOutcome.Accepted };
    }

    if (reference.isTerminal()) {
      return WagerTransaction.rejectedEvaluation(
        RejectionCode.ReferenceNotProcessed,
      );
    }

    return { outcome: ReferenceOutcome.Waiting };
  }

  private belongsToTheSameRoundAs(reference: WagerTransaction): boolean {
    return (
      reference.id !== this.id &&
      reference.providerId === this.providerId &&
      reference.playerId === this.playerId &&
      reference.walletId === this.walletId &&
      reference.roundId === this.roundId
    );
  }

  private transitionTo(nextStatus: WagerTransactionStatus): void {
    if (!allowedStatusTransitions[this.currentStatus].includes(nextStatus)) {
      throw new InvalidTransactionStateError(
        this.id,
        this.currentStatus,
        nextStatus,
      );
    }

    this.currentStatus = nextStatus;

    if (this.isTerminal()) {
      this.scheduledReferenceAttemptAt = undefined;
    }
  }

  private policy(): WagerTransactionKindPolicy {
    return wagerTransactionKindPolicies[this.kind];
  }

  private static pending(props: CreateWagerTransactionProps): WagerTransaction {
    return new WagerTransaction({
      ...props,
      status: WagerTransactionStatus.Pending,
      referenceTransactionId: undefined,
      failureCode: undefined,
      observedBalance: undefined,
      processedAt: undefined,
      referenceAttempts: 0,
      nextReferenceAttemptAt: undefined,
    });
  }

  private static assertAmount(
    kind: WagerTransactionKind,
    money: Money,
    policy: WagerTransactionKindPolicy,
  ): void {
    const isRefusedZero = money.isZero() && !policy.allowsZeroAmount;

    if (money.isNegative() || isRefusedZero) {
      throw new InvalidTransactionAmountError(kind, money);
    }
  }

  private static assertReference(
    kind: WagerTransactionKind,
    referenceExternalTransactionId: string | undefined,
    policy: WagerTransactionKindPolicy,
  ): void {
    const hasReference = referenceExternalTransactionId !== undefined;

    const isMissingRequiredReference =
      policy.referenceRequirement === ReferenceRequirement.Required &&
      !hasReference;

    if (isMissingRequiredReference) {
      throw new ReferenceRequiredError(kind);
    }

    const hasForbiddenReference =
      policy.referenceRequirement === ReferenceRequirement.Forbidden &&
      hasReference;

    if (hasForbiddenReference) {
      throw new ReferenceNotAllowedError(kind);
    }
  }

  private static rejectedEvaluation(
    rejectionCode: RejectionCode,
  ): ReferenceEvaluation {
    return { outcome: ReferenceOutcome.Rejected, rejectionCode };
  }
}
