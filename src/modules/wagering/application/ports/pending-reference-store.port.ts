export interface PendingReferenceClaim {
  readonly dueAt: Date;
  readonly leaseUntil: Date;
  readonly limit: number;
}

export interface ClaimedPendingReference {
  readonly transactionId: string;
  readonly walletId: string;
}

export abstract class PendingReferenceStorePort {
  abstract claimDue(
    claim: PendingReferenceClaim,
  ): Promise<ClaimedPendingReference[]>;
}
