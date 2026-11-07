'use strict';
/**
 * Reviewed CV2-05f3-3 runner. It creates ONE scratch database named keyif_cv2_05f3_scratch_<12 hex> on the local Postgres, brings it to this checkout's
 * migration chain with `prisma migrate deploy` (forward only, scratch URL only), runs `test/catalog-bulk.db-check.ts` against it and DROPS it again
 * (also on failure), then verifies that it is gone. It never connects to, migrates or writes keyif, keyif_catalog, keyif_catalog_e2e, keyif_mobile*,
 * keyif_editor or any other database: the administrative connection goes to the maintenance database `postgres` and does CREATE/DROP of the scratch name
 * only. No storage and no network (the public-object preflight of the check is a function); no server is started.
 *
 * DATABASE_URL (environment or the repository .env) only supplies host, port and credentials and must name the local port 5432.
 */
const { createRequire } = require('node:module');
const { join, resolve } = require('node:path');
const { mkdirSync, writeFileSync } = require('node:fs');
const { randomBytes } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const workerRoot = resolve(__dirname, '..'),
  repo = resolve(workerRoot, '../..');
const req = createRequire(join(workerRoot, 'package.json'));
const { Client } = req('pg');
const input = { ...process.env };
req('dotenv').config({
  path: [join(workerRoot, '.env'), join(repo, '.env'), process.env.CV2_05F3_ENV_FILE ?? ''].filter(
    Boolean,
  ),
  processEnv: input,
  quiet: true,
});
const base = new URL(input.DATABASE_URL || '');
if (
  !['postgres:', 'postgresql:'].includes(base.protocol) ||
  !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname) ||
  (base.port || '5432') !== '5432' ||
  !base.username
)
  throw new Error('Unexpected local target');
const scratch = `keyif_cv2_05f3_scratch_${randomBytes(6).toString('hex')}`;
if (!/^keyif_cv2_05f3_scratch_[0-9a-f]{12}$/.test(scratch)) throw new Error('bad scratch name');
const urlFor = (database) => {
  const u = new URL(base.href);
  u.pathname = `/${database}`;
  u.search = '';
  u.port = '5432';
  return u.href;
};
const output = join(process.env.TMPDIR || '/tmp', `cv2-05f3-${scratch}`);
mkdirSync(output, { mode: 0o700 });
(async () => {
  const admin = new Client({ connectionString: urlFor('postgres'), connectionTimeoutMillis: 5000 });
  await admin.connect();
  let status;
  try {
    const me = (
      await admin.query(
        'SELECT current_database() AS db,(SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS su',
      )
    ).rows[0];
    if (me.db !== 'postgres' || !me.su)
      throw new Error('Superuser on the maintenance database required');
    await admin.query(`CREATE DATABASE "${scratch}"`);
    const env = {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      TMPDIR: process.env.TMPDIR,
      DATABASE_URL: urlFor(scratch),
      PRISMA_HIDE_UPDATE_MESSAGE: '1',
      CHECKPOINT_DISABLE: '1',
    };
    const migrate = spawnSync(
      'pnpm',
      ['--filter', '@keyif/api', 'exec', 'prisma', 'migrate', 'deploy'],
      { cwd: repo, env, encoding: 'utf8' },
    );
    writeFileSync(join(output, 'migration.log'), migrate.stdout + migrate.stderr, { mode: 0o600 });
    if (migrate.status !== 0) throw new Error(`scratch migration failed (exit ${migrate.status})`);
    const run = spawnSync(
      'pnpm',
      [
        '--filter',
        '@keyif/worker',
        'exec',
        'vitest',
        'run',
        '--config',
        'vitest.catalog-bulk.config.ts',
      ],
      {
        cwd: repo,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          TMPDIR: process.env.TMPDIR,
          CV2_05F3_DB_REVIEWED: '1',
          CV2_05F3_SCRATCH_URL: urlFor(scratch),
          NODE_ENV: 'test',
        },
        encoding: 'utf8',
      },
    );
    writeFileSync(join(output, 'db-check.log'), run.stdout + run.stderr, { mode: 0o600 });
    status = run.status ?? 1;
    console.log(JSON.stringify({ directory: output, dbCheckExit: run.status }));
    if (run.status !== 0) console.error(run.stdout.slice(-6000), run.stderr.slice(-3000));
    else
      console.log(
        (run.stdout + run.stderr)
          .split('\n')
          .filter((l) => /Tests|timings|passed|failed/.test(l))
          .join('\n'),
      );
  } finally {
    await admin.query(`DROP DATABASE IF EXISTS "${scratch}" WITH (FORCE)`);
    const left = (
      await admin.query('SELECT count(*)::int AS n FROM pg_database WHERE datname=$1', [scratch])
    ).rows[0].n;
    console.log(JSON.stringify({ scratch, dropped: left === 0 }));
    await admin.end();
    if (left !== 0) status = 1;
  }
  process.exitCode = status ?? 1;
})().catch((error) => {
  console.error(`CV2-05f3-3 runner failed: ${error.message}`);
  process.exitCode = 1;
});
