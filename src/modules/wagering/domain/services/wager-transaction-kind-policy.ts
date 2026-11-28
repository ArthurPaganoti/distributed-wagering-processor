import { WagerTransactionKind } from '../value-objects/wager-transaction-kind.js';

export const ReferenceRequirement = {
  Required: 'REQUIRED',
  Optional: 'OPTIONAL',
  Forbidden: 'FORBIDDEN',
} as const;

export type ReferenceRequirement =
  (typeof ReferenceRequirement)[keyof typeof ReferenceRequirement];

export const LedgerEffect = {
  Debit: 'DEBIT',
  Credit: 'CREDIT',
  None: 'NONE',
  InverseOfReference: 'INVERSE_OF_REFERENCE',
} as const;

export type LedgerEffect = (typeof LedgerEffect)[keyof typeof LedgerEffect];

export interface WagerTransactionKindPolicy {
  readonly submittable: boolean;
  readonly referenceRequirement: ReferenceRequirement;
  readonly allowedReferenceKinds: readonly WagerTransactionKind[];
  readonly ledgerEffect: LedgerEffect;
  readonly reversal: boolean;
  readonly allowsZeroAmount: boolean;
}

export const wagerTransactionKindPolicies: Readonly<
  Record<WagerTransactionKind, WagerTransactionKindPolicy>
> = {
  [WagerTransactionKind.Opening]: {
    submittable: false,
    referenceRequirement: ReferenceRequirement.Forbidden,
    allowedReferenceKinds: [],
    ledgerEffect: LedgerEffect.Credit,
    reversal: false,
    allowsZeroAmount: false,
  },
  [WagerTransactionKind.Bet]: {
    submittable: true,
    referenceRequirement: ReferenceRequirement.Forbidden,
    allowedReferenceKinds: [],
    ledgerEffect: LedgerEffect.Debit,
    reversal: false,
    allowsZeroAmount: false,
  },
  [WagerTransactionKind.Win]: {
    submittable: true,
    referenceRequirement: ReferenceRequirement.Optional,
    allowedReferenceKinds: [WagerTransactionKind.Bet],
    ledgerEffect: LedgerEffect.Credit,
    reversal: false,
    allowsZeroAmount: false,
  },
  [WagerTransactionKind.Loss]: {
    submittable: true,
    referenceRequirement: ReferenceRequirement.Optional,
    allowedReferenceKinds: [WagerTransactionKind.Bet],
    ledgerEffect: LedgerEffect.None,
    reversal: false,
    allowsZeroAmount: true,
  },
  [WagerTransactionKind.Refund]: {
    submittable: true,
    referenceRequirement: ReferenceRequirement.Required,
    allowedReferenceKinds: [WagerTransactionKind.Bet],
    ledgerEffect: LedgerEffect.Credit,
    reversal: true,
    allowsZeroAmount: false,
  },
  [WagerTransactionKind.Rollback]: {
    submittable: true,
    referenceRequirement: ReferenceRequirement.Required,
    allowedReferenceKinds: [
      WagerTransactionKind.Bet,
      WagerTransactionKind.Win,
      WagerTransactionKind.Refund,
    ],
    ledgerEffect: LedgerEffect.InverseOfReference,
    reversal: true,
    allowsZeroAmount: false,
  },
};

const allKinds = Object.values(WagerTransactionKind);

export const submittableKinds: readonly WagerTransactionKind[] =
  allKinds.filter((kind) => wagerTransactionKindPolicies[kind].submittable);

export const reversalKinds: readonly WagerTransactionKind[] = allKinds.filter(
  (kind) => wagerTransactionKindPolicies[kind].reversal,
);
