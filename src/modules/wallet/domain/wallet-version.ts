export const firstWalletVersion = 1;

export function isValidWalletVersion(version: number): boolean {
  return Number.isSafeInteger(version) && version >= firstWalletVersion;
}
