import { z } from 'zod';

export const defaultLedgerPageSize = 50;
export const maximumLedgerPageSize = 100;

export const walletParametersSchema = z.strictObject({
  walletId: z.uuid(),
});

function isPageSize(value: string): boolean {
  const size = Number(value);
  return (
    String(size) === value &&
    Number.isSafeInteger(size) &&
    size >= 1 &&
    size <= maximumLedgerPageSize
  );
}

export const ledgerQuerySchema = z.strictObject({
  cursor: z.string().min(1).optional(),
  limit: z
    .string()
    .refine(isPageSize, {
      message: `Must be a whole number from 1 to ${String(maximumLedgerPageSize)}`,
    })
    .transform(Number)
    .optional(),
});
