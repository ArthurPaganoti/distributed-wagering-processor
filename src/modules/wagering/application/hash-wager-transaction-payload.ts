import { createHash } from 'node:crypto';
import {
  canonicalizeWagerTransactionPayload,
  type WagerTransactionPayload,
} from '../domain/wager-transaction-payload.js';

export function hashWagerTransactionPayload(
  payload: WagerTransactionPayload,
): string {
  return createHash('sha256')
    .update(canonicalizeWagerTransactionPayload(payload), 'utf8')
    .digest('hex');
}
