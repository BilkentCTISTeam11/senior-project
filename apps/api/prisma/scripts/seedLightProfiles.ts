/**
 * S7-02 (Işık-2): local entry of the light-profile seed (loads .env for DATABASE_URL and storage).
 * The production image runs the compiled `node /app/api/dist/catalog/light-profiles-cli.js` instead (same code).
 *
 *   pnpm --filter @keyif/api seed:light-profiles --expect-database keyif_s7 [--dry-run]
 */
import { config as loadEnv } from 'dotenv';
import { main } from '../../src/catalog/light-profiles-cli';

loadEnv({ path: ['.env', '../../.env'], quiet: true });

void main().then((code) => {
  process.exitCode = code;
});
