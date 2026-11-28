export const RejectionCode = {
  InsufficientFunds: 'INSUFFICIENT_FUNDS',
  ReversalWouldOverdraw: 'REVERSAL_WOULD_OVERDRAW',
  ReferenceNotFound: 'REFERENCE_NOT_FOUND',
  ReferenceMismatch: 'REFERENCE_MISMATCH',
  ReferenceNotProcessed: 'REFERENCE_NOT_PROCESSED',
  InvalidReferenceKind: 'INVALID_REFERENCE_KIND',
  AlreadyReversed: 'ALREADY_REVERSED',
  AmountMismatch: 'AMOUNT_MISMATCH',
  CurrencyMismatch: 'CURRENCY_MISMATCH',
  WalletOwnerMismatch: 'WALLET_OWNER_MISMATCH',
  AmountOutOfRange: 'AMOUNT_OUT_OF_RANGE',
} as const;

export type RejectionCode = (typeof RejectionCode)[keyof typeof RejectionCode];

export const InfrastructureFailureCode = {
  ProcessingFailed: 'PROCESSING_FAILED',
} as const;

export type InfrastructureFailureCode =
  (typeof InfrastructureFailureCode)[keyof typeof InfrastructureFailureCode];

export type FailureCode = RejectionCode | InfrastructureFailureCode;
