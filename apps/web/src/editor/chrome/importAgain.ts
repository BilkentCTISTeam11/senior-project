/**
 * Chromium remembers that a module could not be loaded and answers a second `import()` of the same address from memory, without asking the
 * server again. The address is only known from the error it gives. Returns that address with a mark for this try, or null where the error names
 * none (Safari): there the plain `import()` is tried again.
 */
export function addressAgain(error: unknown, origin: string, tryNumber: number): string | null {
  const named = error instanceof Error ? /https?:\/\/\S+/.exec(error.message)?.[0] : undefined;
  if (!named || !URL.canParse(named)) return null;
  const address = new URL(named);
  if (address.origin !== origin) return null;
  address.searchParams.set('try', String(tryNumber));
  return address.href;
}
