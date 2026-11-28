import { InvalidRequestError } from '../../../../core/presentation/http/validation/invalid-request.error.js';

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
  return Buffer.from(JSON.stringify(content), 'utf8').toString('base64url');
}

export function decodeLedgerCursor(cursor: string): number {
  let content: unknown;
  try {
    content = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw invalidCursor();
  }
  const afterWalletVersion =
    typeof content === 'object' && content !== null
      ? (content as Partial<LedgerCursorContent>).afterWalletVersion
      : undefined;
  if (
    typeof afterWalletVersion !== 'number' ||
    !Number.isSafeInteger(afterWalletVersion) ||
    afterWalletVersion < 1 ||
    encodeLedgerCursor(afterWalletVersion) !== cursor
  ) {
    throw invalidCursor();
  }
  return afterWalletVersion;
}
