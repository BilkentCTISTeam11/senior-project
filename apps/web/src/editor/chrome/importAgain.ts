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

/** `load`, a dynamic import, which after a failure asks at a new address. Make it once for a file, outside the component: the tries are counted here. */
export function retrying<T>(
  load: () => Promise<T>,
  origin?: string,
  importer: (address: string) => Promise<T> = (address) => import(/* @vite-ignore */ address) as Promise<T>,
): () => Promise<T> {
  let tries = 0, address: string | null = null;
  return async () => {
    try {
      return await (address ? importer(address) : load());
    } catch (error) {
      tries += 1;
      address = addressAgain(error, origin ?? window.location.origin, tries);
      throw error;
    }
  };
}

/** A file of the app that could not be loaded, as Chromium, Firefox and Safari say it. */
export const isLoadFailure = (error: unknown): boolean => error instanceof Error && /dynamically imported module|importing a module script/i.test(error.message);
