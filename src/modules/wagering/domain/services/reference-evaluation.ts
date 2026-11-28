import type { RejectionCode } from '../value-objects/failure-code.js';

export const ReferenceOutcome = {
  Accepted: 'ACCEPTED',
  Waiting: 'WAITING',
  Rejected: 'REJECTED',
} as const;

export type ReferenceEvaluation =
  | { readonly outcome: typeof ReferenceOutcome.Accepted }
  | { readonly outcome: typeof ReferenceOutcome.Waiting }
  | {
      readonly outcome: typeof ReferenceOutcome.Rejected;
      readonly rejectionCode: RejectionCode;
    };
