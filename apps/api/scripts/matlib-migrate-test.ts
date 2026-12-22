/**
 * OC-30 step 1 (A6): `prisma migrate deploy` on the TEST database only (`oc_test_oc27` at 127.0.0.1:5443), refused
 * otherwise. Never `migrate dev`, `db push` or a reset: the test database is shared with the batch-1 stack.
 *   DATABASE_URL=... pnpm --filter @keyif/api exec tsx scripts/matlib-migrate-test.ts
 */
import { execFileSync } from 'node:child_process';
import { assertTestDatabase } from './lib/matlib/test-stack-guard';

assertTestDatabase(process.env.DATABASE_URL);
execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], { stdio: 'inherit', env: process.env });
