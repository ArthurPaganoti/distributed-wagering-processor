export function copyDate(date: Date): Date {
  return new Date(date.getTime());
}

export function copyOptionalDate(date: Date | undefined): Date | undefined {
  return date === undefined ? undefined : copyDate(date);
}
