/**
 * Production-safe bootstrap for a fresh database: plan definitions, room templates and (only with
 * --create-admin, from ADMIN_EMAIL / ADMIN_PASSWORD) the admin. NOT the development seed: no catalogue, vendors, products or demo users, no storage.
 *
 *   pnpm --filter @keyif/api seed:bootstrap [--expect-database NAME] [--create-admin] [--sync-plans] [--no-rooms]
 *
 * This file is the local entry (it loads .env for DATABASE_URL). On the server the same code runs compiled:
 * `node /app/api/dist/bootstrap/cli.js --expect-database keyif` (docs/tasks/catalog/CV2-05h-ops-runbook.md, step 2.1).
 */
import { config as loadEnv } from 'dotenv';
import { main } from '../src/bootstrap/cli';

loadEnv({ path: ['.env', '../../.env'], quiet: true });

void main().then((code) => {
  process.exitCode = code;
});
