/**
 * An error whose message the bootstrap may print as is (it never contains credentials or hashes). Any other error
 * (Prisma, driver) is printed by name and code only: those messages can embed query arguments such as a password hash.
 */
export class Refusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'Refusal';
  }
}

export function describeError(error: unknown): string {
  if (error instanceof Refusal) return error.message;
  const code = (error as { code?: unknown } | null)?.code;
  const name = error instanceof Error ? error.name : typeof error;
  return `${name}${typeof code === 'string' ? ` ${code}` : ''} (details withheld; see the server logs of the database)`;
}
