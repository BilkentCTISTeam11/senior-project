#!/usr/bin/env node
// M9 e2e runner: sets the isolated e2e target (test/m9-e2e.env), then runs vitest with the given arguments.
//   node test/run-e2e-m9.cjs test/object-data-purge.e2e.ts
//   node test/run-e2e-m9.cjs --migrate        (prisma migrate deploy against the e2e DB only)
//   node test/run-e2e-m9.cjs --seed           (the standard seed against the e2e DB only; docs/ops/mobile.md)
// The guard in test/helpers/e2e-guard.ts refuses anything that is not a *_e2e database and *-e2e buckets.
const { spawnSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');

const env = { ...process.env, KEYIF_E2E_REQUIRE_ISOLATED: '1' };
for (const line of readFileSync(resolve(__dirname, 'm9-e2e.env'), 'utf8').split('\n')) {
  const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
  if (m) env[m[1]] = m[2];
}
const db = new URL(env.DATABASE_URL).pathname.slice(1);
if (!db.endsWith('_e2e') || !env.S3_BUCKET.endsWith('-e2e') || !env.S3_PRIVATE_BUCKET.endsWith('-e2e-private') || !env.REDIS_URL.endsWith('/12')) {
  console.error('run-e2e-m9: refusing: the target is not the isolated e2e set');
  process.exit(1);
}
const args = process.argv.slice(2).filter((a, i) => !(i === 0 && a === '--'));
const cwd = resolve(__dirname, '..');
const cmd = args[0] === '--migrate'
  ? ['pnpm', ['exec', 'prisma', 'migrate', 'deploy']]
  : args[0] === '--seed'
    ? ['pnpm', ['exec', 'tsx', 'prisma/seed.ts']]
    : ['pnpm', ['exec', 'vitest', 'run', '--config', 'vitest.e2e.config.ts', ...args]];
const r = spawnSync(cmd[0], cmd[1], { cwd, env, stdio: 'inherit' });
process.exit(r.status ?? 1);
