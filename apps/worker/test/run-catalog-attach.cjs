'use strict';
/**
 * Reviewed CV2-05v-6c runner. Only keyif_catalog_e2e; no resets, no real storage (a loopback fake S3 inside the check). It applies the
 * pending migrations to e2e only (`prisma migrate deploy`, forward only) and then runs `test/catalog-attach.db-check.ts`, which removes
 * every row it created and compares a whole-database fingerprint before and after.
 */
const { createRequire } = require('node:module');
const { join, resolve } = require('node:path');
const { mkdirSync, writeFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const workerRoot = resolve(__dirname, '..'),
  repo = resolve(workerRoot, '../..');
const req = createRequire(join(workerRoot, 'package.json'));
const { Client } = req('pg');
const input = { ...process.env };
req('dotenv').config({
  path: [join(workerRoot, '.env'), join(repo, '.env')],
  processEnv: input,
  quiet: true,
});
const url = new URL(input.DATABASE_URL || '');
if (
  !['postgres:', 'postgresql:'].includes(url.protocol) ||
  !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
  (url.port || '5432') !== '5432' ||
  !['/keyif_catalog', '/keyif_catalog_e2e'].includes(url.pathname) ||
  url.hash ||
  [...url.searchParams].some(([k, v]) => k !== 'schema' || v !== 'public')
)
  throw new Error('Unexpected local target');
url.pathname = '/keyif_catalog_e2e';
url.search = '';
const output = `/private/tmp/cv2-05v-6c-${randomUUID().replaceAll('-', '')}`;
mkdirSync(output, { mode: 0o700 });
(async () => {
  const e2e = new Client({ connectionString: url.href, connectionTimeoutMillis: 5000 });
  try {
    await e2e.connect();
    const actual = (
      await e2e.query(
        'SELECT current_database() AS db,current_schema() AS schema,inet_server_port() AS port',
      )
    ).rows[0];
    if (actual.db !== 'keyif_catalog_e2e' || actual.schema !== 'public' || actual.port !== 5432)
      throw new Error('Unexpected connected target');
    const history = (
      await e2e.query('SELECT migration_name,finished_at,rolled_back_at FROM _prisma_migrations')
    ).rows;
    if (history.some((r) => !r.finished_at && !r.rolled_back_at))
      throw new Error('Unresolved migration history');
  } finally {
    await e2e.end();
  }
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
    DATABASE_URL: url.href,
    PRISMA_HIDE_UPDATE_MESSAGE: '1',
    CHECKPOINT_DISABLE: '1',
  };
  const migrate = spawnSync(
    'pnpm',
    ['--filter', '@keyif/api', 'exec', 'prisma', 'migrate', 'deploy'],
    {
      cwd: repo,
      env,
      encoding: 'utf8',
    },
  );
  writeFileSync(join(output, 'migration.log'), migrate.stdout + migrate.stderr, { mode: 0o600 });
  if (migrate.status !== 0) throw new Error(`E2E migration failed (exit ${migrate.status})`);
  const run = spawnSync(
    'pnpm',
    [
      '--filter',
      '@keyif/worker',
      'exec',
      'vitest',
      'run',
      '--config',
      'vitest.catalog-attach.config.ts',
    ],
    { cwd: repo, env: { ...env, CV2_05V6C_DB_REVIEWED: '1', NODE_ENV: 'test' }, encoding: 'utf8' },
  );
  writeFileSync(join(output, 'db-check.log'), run.stdout + run.stderr, { mode: 0o600 });
  console.log(JSON.stringify({ directory: output, dbCheckExit: run.status }));
  if (run.status !== 0) {
    console.error(run.stdout.slice(-6000), run.stderr.slice(-3000));
    process.exitCode = 1;
  }
})().catch((error) => {
  console.error(`CV2-05v-6c runner failed: ${error.message}`);
  process.exitCode = 1;
});
