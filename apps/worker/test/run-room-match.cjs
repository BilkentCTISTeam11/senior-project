'use strict';
/**
 * M9-4 P1a DB-check runner: the matcher's real SQL (src/room-match/db.ts, the run state machine and the sweep) against the isolated M9 e2e
 * database only. The target comes from apps/api/test/m9-e2e.env and must be a `*_e2e` database on localhost; the migrations must already
 * be applied (`cd apps/api && node test/run-e2e-m9.cjs --migrate`). It creates one throw-away account and removes it (and everything that
 * cascades from it) at the end.
 *   pnpm --filter @keyif/worker test:room-match:db
 */
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { spawnSync } = require('node:child_process');

const env = { ...process.env };
for (const line of readFileSync(resolve(__dirname, '../../api/test/m9-e2e.env'), 'utf8').split('\n')) {
  const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
  if (m) env[m[1]] = m[2];
}
const url = new URL(env.DATABASE_URL);
if (!['localhost', '127.0.0.1'].includes(url.hostname) || !url.pathname.slice(1).endsWith('_e2e')) {
  console.error('run-room-match: refusing: the target is not a local *_e2e database');
  process.exit(1);
}
env.KEYIF_ROOM_MATCH_DB_CHECK = '1';
const r = spawnSync('pnpm', ['exec', 'vitest', 'run', '--config', 'vitest.room-match.config.ts'], { cwd: resolve(__dirname, '..'), env, stdio: 'inherit' });
process.exit(r.status ?? 1);
