function compareKeys(left: string, right: string): number {
  if (left === right) {
    return 0;
  }

  return left < right ? -1 : 1;
}

export function canonicalJsonOf(value: unknown): string {
  if (Array.isArray(value)) {
    const items = value.map((item) => canonicalJsonOf(item));

    return `[${items.join(',')}]`;
  }

  if (typeof value === 'object' && value !== null) {
    const fields = Object.entries(value as Record<string, unknown>)
      .filter(([, field]) => field !== undefined)
      .sort(([left], [right]) => compareKeys(left, right))
      .map(
        ([key, field]) => `${JSON.stringify(key)}:${canonicalJsonOf(field)}`,
      );

    return `{${fields.join(',')}}`;
  }

  return JSON.stringify(value);
}
