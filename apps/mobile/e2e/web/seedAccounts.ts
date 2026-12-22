import type * as Dotenv from '../../../api/node_modules/dotenv';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

/**
 * Passwords of the `pnpm seed` accounts. Nothing is hard-coded: they come from the shell or the repo-root `.env`
 * (ADMIN_PASSWORD, SEED_VENDOR_PASSWORD), the same values the seed used. Read lazily at sign-in time.
 */
const requireApi = createRequire(resolve(__dirname, '../../../api/package.json'));
let fileEnv: Record<string, string> | undefined;

function seedEnv(name: 'ADMIN_PASSWORD' | 'SEED_VENDOR_PASSWORD'): string {
  if (!fileEnv) {
    const dotenv = requireApi('dotenv') as typeof Dotenv;
    fileEnv = dotenv.config({ path: resolve(__dirname, '../../../../.env'), quiet: true, processEnv: {} }).parsed ?? {};
  }
  const value = process.env[name]?.trim() ? process.env[name]! : fileEnv[name];
  if (!value?.trim())
    throw new Error(`${name} is not set. Set it in the repo-root .env (or the shell) and re-run \`pnpm seed\`.`);
  return value;
}

/** The seeded super admin's password (ADMIN_PASSWORD). */
export const seedAdminPassword = (): string => seedEnv('ADMIN_PASSWORD');
/** The password shared by the seeded demo vendors (SEED_VENDOR_PASSWORD). */
export const seedVendorPassword = (): string => seedEnv('SEED_VENDOR_PASSWORD');
