#!/usr/bin/env node
/**
 * Reviewed runner for the release-blocking CV2-03c matrix (test/surface-admission.db-check.ts).
 *
 *   pnpm --filter @keyif/api test:surface-admission:reviewed
 *
 * It never migrates, seeds or resets. It forces the catalogue e2e database (local host, port 5432, schema public) whatever
 * DATABASE_URL says, Redis DB 6 and the local MinIO bucket, passes a minimal environment, refuses to start when any migration
 * in the repository is pending, failed or has a different checksum than the applied one, observes (never owns) the dev API
 * 3100 / web 5273 listeners and fails when they change, and writes its log and evidence into a private 0700 directory.
 * The db-check itself repeats the URL/schema guard and refuses to run without CV2_03C_REVIEWED=1, which only this runner sets.
 */
const { randomUUID } = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { mkdirSync, openSync, closeSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { createRequire } = require('node:module');
const { resolve, join } = require('node:path');
const { migrationHistoryProblems, readMigrationDirectories, HISTORY_SQL } = require('./migration-history.cjs');

const apiRoot = resolve(__dirname, '..');
const repoRoot = resolve(apiRoot, '../..');
const req = createRequire(join(apiRoot, 'package.json'));
const { Client } = req('pg');

const input = { ...process.env };
req('dotenv').config({ path: [join(apiRoot, '.env'), join(repoRoot, '.env')], processEnv: input, quiet: true });

const parse = (value, label) => {
  try { return new URL(value); } catch { throw new Error(`Invalid ${label} configuration`); }
};
const local = (u) => ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
const db = parse(input.DATABASE_URL, 'database');
if (!local(db) || !['postgres:', 'postgresql:'].includes(db.protocol) || (db.port || '5432') !== '5432'
  || !['/keyif_catalog', '/keyif_catalog_e2e'].includes(db.pathname) || db.hash
  || [...db.searchParams].some(([k, v]) => k !== 'schema' || v !== 'public')) {
  throw new Error('Catalogue local database required');
}
db.pathname = '/keyif_catalog_e2e'; db.search = ''; db.port = '5432';
const redis = parse(input.REDIS_URL || 'redis://127.0.0.1:6379/3', 'Redis');
if (!local(redis) || redis.protocol !== 'redis:' || (redis.port || '6379') !== '6379') throw new Error('Catalogue local Redis required');
redis.pathname = '/6'; redis.port = '6379';
const s3 = parse(input.S3_ENDPOINT, 'storage');
if (!local(s3) || s3.protocol !== 'http:' || s3.port !== '9000') throw new Error('Local catalogue storage required');

const allow = new Set(['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'S3_ENDPOINT', 'S3_REGION', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY']);
const env = Object.fromEntries(Object.entries(input).filter(([k]) => allow.has(k) || /^(JWT_|PLAN_|ASSET_MAX_|MOBILE_MAX_)/.test(k)));
Object.assign(env, {
  DATABASE_URL: db.href, REDIS_URL: redis.href, NODE_ENV: 'test', LOG_LEVEL: 'error', S3_BUCKET: 'keyif-catalog',
  S3_FORCE_PATH_STYLE: 'true', ASSET_PUBLIC_URL: 'http://localhost:9000/keyif-catalog', MAIL_PROVIDER: 'noop',
  RATE_LIMIT_ENABLED: 'false', BLENDER_MODE: 'off',
});

function listeners(port) {
  try {
    return execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fp'], { encoding: 'utf8' })
      .split('\n').filter((l) => l.startsWith('p')).map((l) => Number(l.slice(1))).sort((a, b) => a - b);
  } catch (error) {
    if (error.status === 1) return [];
    throw error;
  }
}

async function preflight() {
  const client = new Client({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: 5000 });
  try {
    await client.connect();
    await client.query('BEGIN READ ONLY');
    const { rows: [id] } = await client.query('SELECT current_database() AS db, current_schema() AS schema');
    if (id.db !== 'keyif_catalog_e2e' || id.schema !== 'public') throw new Error('Unexpected database/schema');
    // One shared rule (also enforced by the db-check before its first write): no unresolved failed row, exactly one
    // successful row per migration with the file's checksum; resolved rollback rows are ignored.
    const history = await client.query(HISTORY_SQL);
    const directories = readMigrationDirectories(join(apiRoot, 'prisma/migrations'));
    const problems = migrationHistoryProblems(history.rows, directories);
    if (problems.length) throw new Error(`Migration history not acceptable: ${problems.join('; ')}`);
    const names = directories;
    await client.query('COMMIT');
    return { database: id.db, migrationsVerified: names.length };
  } finally {
    await client.end().catch(() => undefined);
  }
}

(async () => {
  const dir = join(tmpdir(), `cv2-03c-surface-admission-${randomUUID()}`);
  mkdirSync(dir, { mode: 0o700 });
  const live = () => ({ api3100: listeners(3100), web5273: listeners(5273) });
  const evidence = { dir, before: live(), preflight: await preflight() };
  const fd = openSync(join(dir, 'vitest.log'), 'wx', 0o600);
  const child = spawn('pnpm', ['--filter', '@keyif/api', 'exec', 'vitest', 'run', '--config', 'vitest.surface-admission.config.ts'], {
    cwd: repoRoot, env: { ...env, CV2_03C_REVIEWED: '1', CV2_03C_RUN_DIR: dir, FORCE_COLOR: '0' }, stdio: ['ignore', fd, fd],
  });
  closeSync(fd);
  evidence.exitCode = await new Promise((done) => { child.once('error', () => done(1)); child.once('exit', (c) => done(c)); });
  evidence.after = live();
  evidence.liveUnchanged = JSON.stringify(evidence.before) === JSON.stringify(evidence.after);
  evidence.postflight = await preflight();
  writeFileSync(join(dir, 'evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`, { mode: 0o600 });
  console.log(JSON.stringify({ dir, exitCode: evidence.exitCode, liveUnchanged: evidence.liveUnchanged, preflight: evidence.preflight }));
  process.exitCode = evidence.exitCode === 0 && evidence.liveUnchanged ? 0 : 1;
})().catch((error) => { console.error(`RUNNER FAILURE: ${error.message}`); process.exit(1); });
