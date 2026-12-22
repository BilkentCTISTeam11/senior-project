import { randomBytes } from 'node:crypto';
import { isKnownDevPassword } from '../../src/bootstrap/admin';

/**
 * Passwords of the development seed accounts. Nothing is hard-coded: a value comes from the environment, or the seed
 * makes a random one for this run and prints it once on the local console (the dev seed refuses NODE_ENV=production).
 */
export interface SeedPassword {
  value: string;
  /** True when the seed made the value up; it is printed once so the developer can sign in. */
  generated: boolean;
}

export const randomSeedPassword = (): string => randomBytes(18).toString('base64url');

/** Blank counts as unset (`.env.example` ships `ADMIN_PASSWORD=`). A former hard-coded dev default is refused. */
export function seedPassword(
  name: string,
  raw: string | undefined,
  random: () => string = randomSeedPassword,
): SeedPassword {
  if (raw === undefined || !raw.trim()) return { value: random(), generated: true };
  if (isKnownDevPassword(raw))
    throw new Error(
      `${name} is a former hard-coded development password (public in git history). Set your own value (16+ characters) or leave it blank for a random one.`,
    );
  return { value: raw, generated: false };
}
