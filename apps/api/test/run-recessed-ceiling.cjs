'use strict';
/* global fetch, AbortSignal, setTimeout */
/**
 * Reviewed CV2-04g S2 runner (pattern: run-default-spots.cjs). Writes ONLY a database named keyif_cv216_scratch_<8 hex> that it creates and
 * drops (verified gone at the end); never keyif, keyif_catalog, keyif_catalog_e2e, keyif_mobile*, keyif_editor. No object storage is written.
 * Servers: the API on 3101 (Redis DB 6) and the web dev server on 5274, started here (refused when busy) and stopped at the end; the Redis
 * DB 6 keys created under `bull:` are removed. The API must be built first (`pnpm --filter @keyif/api build`).
 *
 *   node apps/api/test/run-recessed-ceiling.cjs
 *
 * Phase `on`: API with RECESS_ENABLED=true, Playwright e2e/recessed-ceiling-editor.spec.ts (place + hole + save + reload, drag, stale tab).
 * Phase `off`: the API restarted with RECESS_ENABLED=false, the same spec in its flag-off block.
 *
 * S2b/S4 reuse: `CV204G_SPEC` (default e2e/recessed-ceiling-editor.spec.ts), `CV204G_FIXTURES` (comma list, default
 * recess-ceiling.sql, each under e2e/fixtures) and `CV204G_PHASES` (default `on,off`) pick what runs; the safety rules do not change.
 */
const { createRequire } = require('node:module');
const { join, resolve } = require('node:path');
const { mkdirSync, writeFileSync, readFileSync } = require('node:fs');
const { randomBytes } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { tmpdir } = require('node:os');

const apiRoot = resolve(__dirname, '..');
const repo = resolve(apiRoot, '../..');
const webRoot = join(repo, 'apps/web');
const req = createRequire(join(apiRoot, 'package.json'));
const { Client } = req('pg');
const Redis = req('ioredis').default ?? req('ioredis');
const input = { ...process.env };
req('dotenv').config({
  path: [join(repo, '.env'), process.env.CV216C2_ENV_FILE ?? ''].filter(Boolean),
  processEnv: input,
  quiet: true,
});
const base = new URL(input.DATABASE_URL || 'x:');
if (
  !['postgres:', 'postgresql:'].includes(base.protocol) ||
  !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname) ||
  (base.port || '5432') !== '5432' ||
  !base.username
)
  throw new Error(
    'Unexpected local target (DATABASE_URL supplies only the local host and credentials)',
  );
const SCRATCH = /^keyif_cv216_scratch_[0-9a-f]{8}$/;
const scratchName = () => {
  const name = `keyif_cv216_scratch_${randomBytes(4).toString('hex')}`;
  if (!SCRATCH.test(name)) throw new Error('bad scratch name');
  return name;
};
const urlFor = (database) => {
  const u = new URL(base.href);
  u.pathname = `/${database}`;
  u.search = '';
  u.port = '5432';
  return u.href;
};
const API_PORT = 3101;
const WEB_PORT = 5274;
const REDIS_URL = 'redis://localhost:6379/6';
const API_REDIS_PATTERN = 'bull:*';
const out = join(tmpdir(), `cv204g-${randomBytes(6).toString('hex')}`);
mkdirSync(out, { mode: 0o700 });
const evidence = { directory: out, scratch: [], dropped: {} };
const log = (line) => console.log(line);
const must = (ok, message) => {
  if (!ok) throw new Error(message);
};
const children = [];

async function connect(name) {
  must(SCRATCH.test(name), `refusing ${name}`);
  const c = new Client({ connectionString: urlFor(name), connectionTimeoutMillis: 5000 });
  await c.connect();
  const db = (await c.query('SELECT current_database() AS db')).rows[0].db;
  must(db === name, 'connected to an unexpected database');
  return c;
}
function run(cmd, args, options) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options });
  return { status: r.status, output: (r.stdout || '') + (r.stderr || '') };
}
const baseEnv = () => ({
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TMPDIR: process.env.TMPDIR,
});
const PLAN_ENV = {
  PLAN_FREE_USER_ROOMS: '5',
  PLAN_FREE_USER_DESIGNS: '5',
  PLAN_FREE_USER_PLACEMENTS: '50',
  PLAN_FREE_VENDOR_LISTINGS: '10',
};
/** Everything the API needs, with every target overridden to the scratch stack. */
const apiEnv = (database, recess = true) => ({
  RECESS_ENABLED: recess ? 'true' : 'false',
  ...baseEnv(),
  NODE_ENV: 'test',
  LOG_LEVEL: 'warn',
  API_PORT: String(API_PORT),
  API_PUBLIC_URL: `http://localhost:${API_PORT}`,
  WEB_PUBLIC_URL: `http://localhost:${WEB_PORT}`,
  CORS_ORIGINS: `http://localhost:${WEB_PORT}`,
  RATE_LIMIT_ENABLED: 'false',
  DATABASE_URL: `${urlFor(database)}?schema=public`,
  REDIS_URL,
  JWT_ACCESS_SECRET: input.JWT_ACCESS_SECRET || 'cv216c2-access-secret-not-real',
  JWT_REFRESH_SECRET: input.JWT_REFRESH_SECRET || 'cv216c2-refresh-secret-not-real',
  JWT_ACCESS_TTL: '15m',
  JWT_REFRESH_TTL: '30d',
  S3_ENDPOINT: input.S3_ENDPOINT || 'http://localhost:9000',
  S3_REGION: 'auto',
  S3_BUCKET: 'keyif-catalog',
  S3_ACCESS_KEY_ID: input.S3_ACCESS_KEY_ID || '',
  S3_SECRET_ACCESS_KEY: input.S3_SECRET_ACCESS_KEY || '',
  S3_FORCE_PATH_STYLE: 'true',
  ASSET_PUBLIC_URL: 'http://localhost:9000/keyif-catalog',
  MAIL_PROVIDER: 'noop',
  MAIL_FROM: 'Keyif <no-reply@keyif.local>',
  MAPTILER_API_KEY: '',
  ...PLAN_ENV,
  ASSET_MAX_TRIANGLES: '50000',
  ASSET_MAX_FILE_BYTES: '5242880',
  ASSET_MAX_TEXTURE_PX: '2048',
  ADMIN_EMAIL: 'admin@keyif.local',
  ADMIN_PASSWORD: 'cv216c2-admin-not-used',
  BLENDER_MODE: 'off',
  WORKER_CONCURRENCY: '1',
  WORKER_TMP_DIR: './tmp',
});
async function waitFor(url, label, ms = 120_000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (r.status < 500) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`${label} did not come up`);
}
async function portFree(port) {
  try {
    await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1500) });
    return false;
  } catch {
    return true;
  }
}
function start(label, cmd, args, options) {
  const child = spawn(cmd, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let text = '';
  child.stdout.on('data', (d) => (text += d));
  child.stderr.on('data', (d) => (text += d));
  children.push({ label, child, text: () => text });
  return child;
}
function stopAll() {
  for (const { label, child, text } of children.splice(0)) {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      // already gone
    }
    writeFileSync(join(out, `${label}.log`), text(), { mode: 0o600 });
  }
}

/** A fresh scratch database: migrated and bootstrapped with `plans`. */
async function scratch(admin, plans) {
  const name = scratchName();
  await admin.query(`CREATE DATABASE "${name}"`);
  evidence.scratch.push(name);
  const scratchUrl = urlFor(name);
  must(!scratchUrl.includes('keyif_catalog_e2e'), 'refusing keyif_catalog_e2e');
  const migrate = run('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: apiRoot,
    env: {
      ...baseEnv(),
      DATABASE_URL: `${scratchUrl}?schema=public`,
      PRISMA_HIDE_UPDATE_MESSAGE: '1',
      CHECKPOINT_DISABLE: '1',
    },
  });
  writeFileSync(join(out, `migration-${name}.log`), migrate.output, { mode: 0o600 });
  must(migrate.status === 0, 'migrate deploy failed');
  const boot = run('pnpm', ['exec', 'tsx', 'prisma/seed-bootstrap.ts', '--expect-database', name], {
    cwd: apiRoot,
    env: {
      ...baseEnv(),
      NODE_ENV: 'production',
      DATABASE_URL: `${scratchUrl}?schema=public`,
      ...plans,
    },
  });
  writeFileSync(join(out, `bootstrap-${name}.log`), boot.output, { mode: 0o600 });
  must(boot.status === 0, `bootstrap failed: ${boot.output.slice(-400)}`);
  return name;
}

async function main(admin) {
  must(await portFree(API_PORT), `port ${API_PORT} is busy`);
  must(await portFree(WEB_PORT), `port ${WEB_PORT} is busy`);
  const name = await scratch(admin, PLAN_ENV);
  log(`PASS setup: ${name} migrated and bootstrapped`);
  const db = await connect(name);
  try {
    for (const fixture of (process.env.CV204G_FIXTURES || 'recess-ceiling.sql').split(',')) {
      must(/^[a-z0-9-]+\.sql$/.test(fixture), `bad fixture name ${fixture}`);
      await db.query(readFileSync(join(webRoot, 'e2e/fixtures', fixture), 'utf8'));
    }
  } finally {
    await db.end();
  }
  start('web', 'pnpm', ['exec', 'vite', '--port', String(WEB_PORT), '--strictPort'], {
    cwd: webRoot,
    env: {
      ...baseEnv(),
      WEB_DEV_PORT: String(WEB_PORT),
      WEB_DEV_API_PROXY: `http://localhost:${API_PORT}`,
    },
  });
  await waitFor(`http://localhost:${WEB_PORT}/`, 'web 5274');
  must(/^e2e\/[a-z0-9.-]+\.spec\.ts$/.test(process.env.CV204G_SPEC || 'e2e/recessed-ceiling-editor.spec.ts'), 'bad spec path');
  const wanted = (process.env.CV204G_PHASES || 'on,off').split(',');
  for (const [phaseName, recess] of [
    ['on', true],
    ['off', false],
  ].filter(([phaseName]) => wanted.includes(phaseName))) {
    const env = apiEnv(name, recess);
    must(
      !env.DATABASE_URL.includes('keyif_catalog_e2e') && env.DATABASE_URL.includes(`/${name}?`),
      'API database is not the scratch one',
    );
    const api = start(`api-${phaseName}`, 'node', ['dist/main.js'], { cwd: apiRoot, env });
    await waitFor(`http://localhost:${API_PORT}/api/v1/health`, `API 3101 (${phaseName})`);
    const pw = run(
      'pnpm',
      [
        'exec',
        'playwright',
        'test',
        process.env.CV204G_SPEC || 'e2e/recessed-ceiling-editor.spec.ts',
        '--reporter',
        'line',
      ],
      {
        cwd: webRoot,
        env: {
          ...baseEnv(),
          E2E_BASE_URL: `http://localhost:${WEB_PORT}`,
          CV204G_REVIEWED: '1',
          CV204G_PHASE: phaseName,
        },
      },
    );
    writeFileSync(join(out, `playwright-${phaseName}.log`), pw.output, { mode: 0o600 });
    evidence[`playwright_${phaseName}`] = (
      (pw.output.match(/\d+ passed.*$/m) || [''])[0] +
      ' ' +
      (pw.output.match(/\d+ (failed|skipped).*$/m) || [''])[0]
    ).trim();
    log(
      `${pw.status === 0 ? 'PASS' : 'FAIL'} Playwright (${phaseName}): ${evidence[`playwright_${phaseName}`]}`,
    );
    try {
      process.kill(-api.pid, 'SIGTERM');
    } catch {
      /* gone */
    }
    await new Promise((r) => setTimeout(r, 2000));
    must(pw.status === 0, `Playwright ${phaseName} failed; see ${out}/playwright-${phaseName}.log`);
  }
}

(async () => {
  const admin = new Client({ connectionString: urlFor('postgres'), connectionTimeoutMillis: 5000 });
  await admin.connect();
  const redis = new Redis(REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1 });
  let failure;
  let redisBefore = new Set();
  try {
    const me = (
      await admin.query(
        'SELECT current_database() AS db,(SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS su',
      )
    ).rows[0];
    must(me.db === 'postgres' && me.su, 'Superuser on the maintenance database required');
    await redis.connect();
    redisBefore = new Set(await redis.keys(API_REDIS_PATTERN));
    await main(admin);
  } catch (error) {
    failure = error;
    console.error(`FAIL ${error.message}`);
  } finally {
    stopAll();
    for (const name of evidence.scratch) {
      if (!SCRATCH.test(name)) continue;
      await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      evidence.dropped[name] =
        (await admin.query('SELECT count(*)::int AS n FROM pg_database WHERE datname=$1', [name]))
          .rows[0].n === 0;
    }
    await admin.end();
    try {
      const created = (await redis.keys(API_REDIS_PATTERN)).filter((k) => !redisBefore.has(k));
      if (created.length) await redis.del(...created);
      evidence.redisKeysRemoved = created.length;
      await redis.quit();
    } catch (error) {
      evidence.redisError = error.message;
    }
    writeFileSync(join(out, 'evidence.json'), JSON.stringify(evidence, null, 2), { mode: 0o600 });
    console.log(
      JSON.stringify({
        directory: out,
        scratch: evidence.scratch,
        dropped: evidence.dropped,
        redisKeysRemoved: evidence.redisKeysRemoved,
      }),
    );
    if (failure || Object.values(evidence.dropped).some((v) => !v)) process.exitCode = 1;
  }
})();
