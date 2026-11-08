'use strict';
/**
 * Reviewed CV2-04g S3 runner (spec docs/tasks/catalog/CV2-04g-recessed-ceiling-spot.md §6 "Importer", §11), the pattern of
 * run-catalog-object.cjs reduced to what the recessed wave needs:
 *
 *   CV204G_ENV_FILE=/path/to/.env node apps/worker/test/run-catalog-object-rec.cjs
 *
 * Writes ONLY a database named keyif_cv216_scratch_<8 hex> that it creates and drops (verified gone at the end). DATABASE_URL (environment or
 * the env file) supplies only the local host and credentials (loopback, port 5432); the administrative connection goes to the maintenance
 * database `postgres` and issues CREATE/DROP of the scratch name only. It never connects to keyif, keyif_catalog, keyif_catalog_e2e,
 * keyif_mobile*, keyif_editor. NO object store, Redis or server port is used (the apply preflight is answered from the frozen scratch objects);
 * the evidence goes to a private 0700 directory.
 *
 * Steps: scratch database -> `prisma migrate deploy` (head, including the CIRCLE migration) -> bootstrap -> the DB-check
 * (test/catalog-object-rec.db-check.ts: verify, plan, canary apply with the recess columns, NOOP/CONFLICT, deactivate/reactivate, rollback with a
 * design-referenced member retained) -> drop.
 *
 * CV204G_REAL_SCRATCH=<abs dir> runs the DB-check against the REAL committed rec set (its 36 objects copied read-only from <dir>/objects; only
 * possible after `freeze --kind object --set rec` pinned it); without it a fixture set is frozen into a temporary repository copy.
 */
const { createRequire } = require('node:module');
const { join, resolve } = require('node:path');
const { mkdirSync, writeFileSync } = require('node:fs');
const { randomBytes } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { tmpdir } = require('node:os');

const workerRoot = resolve(__dirname, '..');
const repo = resolve(workerRoot, '../..');
const apiRoot = join(repo, 'apps/api');
const req = createRequire(join(workerRoot, 'package.json'));
const { Client } = req('pg');
const input = { ...process.env };
req('dotenv').config({
  path: [join(repo, '.env'), process.env.CV204G_ENV_FILE ?? ''].filter(Boolean),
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
const out = join(tmpdir(), `cv204g-${randomBytes(6).toString('hex')}`);
mkdirSync(out, { mode: 0o700 });
const evidence = { directory: out, scratch: [], dropped: {} };
const log = (line) => console.log(line);
const must = (ok, message) => {
  if (!ok) throw new Error(message);
};
const baseEnv = () => ({
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TMPDIR: process.env.TMPDIR,
});
function run(cmd, args, options) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options });
  return { status: r.status, output: (r.stdout || '') + (r.stderr || '') };
}

async function main(admin) {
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
  writeFileSync(join(out, 'migration.log'), migrate.output, { mode: 0o600 });
  must(migrate.status === 0, 'migrate deploy failed');
  const boot = run('pnpm', ['exec', 'tsx', 'prisma/seed-bootstrap.ts', '--expect-database', name], {
    cwd: apiRoot,
    env: {
      ...baseEnv(),
      NODE_ENV: 'production',
      DATABASE_URL: `${scratchUrl}?schema=public`,
      PLAN_FREE_USER_ROOMS: '5',
      PLAN_FREE_USER_DESIGNS: '5',
      PLAN_FREE_USER_PLACEMENTS: '50',
      PLAN_FREE_VENDOR_LISTINGS: '10',
    },
  });
  writeFileSync(join(out, 'bootstrap.log'), boot.output, { mode: 0o600 });
  must(boot.status === 0, `bootstrap failed: ${boot.output.slice(-400)}`);
  log(`PASS setup: ${name} migrated (head) and bootstrapped`);

  const check = run(
    'pnpm',
    ['exec', 'vitest', 'run', '--config', 'vitest.catalog-object-rec.config.ts'],
    {
      cwd: workerRoot,
      env: {
        ...baseEnv(),
        NODE_ENV: 'test',
        CV204G_DB_REVIEWED: '1',
        CV204G_SCRATCH_URL: scratchUrl,
        ...(input.CV204G_REAL_SCRATCH ? { CV204G_REAL_SCRATCH: input.CV204G_REAL_SCRATCH } : {}),
      },
    },
  );
  writeFileSync(join(out, 'db-check.log'), check.output, { mode: 0o600 });
  evidence.dbCheck = (check.output.match(/Tests\s+.*$/m) || [''])[0].trim();
  evidence.dbCheckEvidence = (check.output.match(/CV204G evidence (.*)$/m) || [])[1];
  must(check.status === 0, `DB-check failed (${evidence.dbCheck}); see ${out}/db-check.log`);
  log(
    `PASS importer DB-check (${input.CV204G_REAL_SCRATCH ? 'REAL committed set' : 'fixture set'}): ${evidence.dbCheck}`,
  );
}

(async () => {
  const admin = new Client({ connectionString: urlFor('postgres'), connectionTimeoutMillis: 5000 });
  await admin.connect();
  let failure;
  try {
    const me = (
      await admin.query(
        'SELECT current_database() AS db,(SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS su',
      )
    ).rows[0];
    must(me.db === 'postgres' && me.su, 'Superuser on the maintenance database required');
    await main(admin);
  } catch (error) {
    failure = error;
    console.error(`FAIL ${error.message}`);
  } finally {
    for (const name of evidence.scratch) {
      if (!SCRATCH.test(name)) continue;
      await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      evidence.dropped[name] =
        (await admin.query('SELECT count(*)::int AS n FROM pg_database WHERE datname=$1', [name]))
          .rows[0].n === 0;
    }
    await admin.end();
    writeFileSync(join(out, 'evidence.json'), JSON.stringify(evidence, null, 2), { mode: 0o600 });
    console.log(
      JSON.stringify({ directory: out, scratch: evidence.scratch, dropped: evidence.dropped }),
    );
    if (failure || Object.values(evidence.dropped).some((v) => !v)) process.exitCode = 1;
  }
})();
