import { resolve } from 'node:path';

/**
 * The owner's decision of 2026-11-26 (OC-12 S7, the openapi.json refresh): `KEYIF_NO_DOTENV=1` leaves every `.env` file
 * unread, for a run that must not read local secrets (an agent's export of the OpenAPI document). Without it nothing
 * changes: the API and `openapi-export` read the `.env` files exactly as before. Only the exact value `1` turns it on.
 */
export function dotenvDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.KEYIF_NO_DOTENV === '1';
}

/** ConfigModule's `.env` files: the app's own, then the repo root's (it is shared by api and worker); none when disabled. */
export function envFilePaths(cwd: string = process.cwd(), env: NodeJS.ProcessEnv = process.env): string[] {
  return dotenvDisabled(env) ? [] : [resolve(cwd, '.env'), resolve(cwd, '../../.env')];
}
