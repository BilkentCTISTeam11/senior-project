import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';

/**
 * Passwords of the `pnpm seed` accounts. Nothing is hard-coded: they come from the shell or the repo-root `.env`
 * (ADMIN_PASSWORD, SEED_VENDOR_PASSWORD), the same values the seed used. Read lazily, so listing specs or running
 * specs that do not sign in as a seed account works without them.
 */
const rootDir = fileURLToPath(new URL('../../..', import.meta.url));
let fileEnv: Record<string, string> | undefined;

function seedEnv(name: 'ADMIN_PASSWORD' | 'SEED_VENDOR_PASSWORD'): string {
  fileEnv ??= loadEnv('development', rootDir, '');
  const value = process.env[name]?.trim() ? process.env[name]! : fileEnv[name];
  if (!value?.trim())
    throw new Error(
      `${name} is not set. Set it in the repo-root .env (or the shell) and re-run \`pnpm seed\` so the seed accounts use it.`,
    );
  return value;
}

/** The seeded super admin's password (ADMIN_PASSWORD). */
export const seedAdminPassword = (): string => seedEnv('ADMIN_PASSWORD');
/** The password shared by the seeded demo vendors (SEED_VENDOR_PASSWORD). */
export const seedVendorPassword = (): string => seedEnv('SEED_VENDOR_PASSWORD');
