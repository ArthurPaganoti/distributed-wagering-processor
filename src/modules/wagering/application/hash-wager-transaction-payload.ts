import { sha256Of } from '../../../core/application/hashing/sha256-of.js';
import {
  canonicalizeWagerTransactionPayload,
  type WagerTransactionPayload,
} from '../domain/wager-transaction-payload.js';

export function hashWagerTransactionPayload(
  payload: WagerTransactionPayload,
): string {
  return sha256Of(canonicalizeWagerTransactionPayload(payload));
}
