export function describeReceivedValue(value: unknown): string {
  return JSON.stringify(value) ?? String(value);
}
