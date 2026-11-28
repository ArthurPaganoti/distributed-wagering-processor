import { InvalidRequestError } from '../../../../../shared/adapters/inbound/http/validation/invalid-request.error.js';
import { isValidWalletVersion } from '../../../domain/value-objects/wallet-version.js';

const cursorEncoding = 'base64url';
const contentEncoding = 'utf8';

interface LedgerCursorContent {
  readonly afterWalletVersion: number;
}

function invalidCursor(): InvalidRequestError {
  return new InvalidRequestError(
    'The cursor is not one this api returned',
    [{ field: 'cursor', message: 'Unknown cursor' }],
    'INVALID_CURSOR',
  );
}

export function encodeLedgerCursor(afterWalletVersion: number): string {
  const content: LedgerCursorContent = { afterWalletVersion };

  const json = JSON.stringify(content);

  return Buffer.from(json, contentEncoding).toString(cursorEncoding);
}

export function decodeLedgerCursor(cursor: string): number {
  let content: unknown;

  try {
    const json = Buffer.from(cursor, cursorEncoding).toString(contentEncoding);

    content = JSON.parse(json);
  } catch {
    throw invalidCursor();
  }

  const afterWalletVersion =
    typeof content === 'object' && content !== null
      ? (content as Partial<LedgerCursorContent>).afterWalletVersion
      : undefined;

  const isCursorOfThisApi =
    typeof afterWalletVersion === 'number' &&
    isValidWalletVersion(afterWalletVersion) &&
    encodeLedgerCursor(afterWalletVersion) === cursor;

  if (!isCursorOfThisApi) {
    throw invalidCursor();
  }

  return afterWalletVersion;
}
