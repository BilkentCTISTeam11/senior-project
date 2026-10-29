'use strict';
/** Reviewed CV2-05b-2/-3 runner. Only e2e + a fresh named scratch DB; no resets, HTTP or real storage; the legacy seed only with --with-legacy-seed (e2e, fake loopback S3). */
const { createRequire } = require('node:module');
const { join, resolve } = require('node:path');
const { readdirSync, readFileSync, mkdirSync, writeFileSync } = require('node:fs');
const { randomUUID, createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
// Owner-approved 2026-10-28: `--with-legacy-seed` also re-runs the legacy prisma seed against keyif_catalog_e2e only
// (from inside the DB-check, after an importer apply, with a loopback fake S3) and restores e2e afterwards.
const legacySeed = process.argv.slice(2).includes('--with-legacy-seed');
// 05b-3: `--manifest-src` resolves @keyif/catalog-manifest from its sources (when the package dist was not rebuilt).
const manifestSrc = process.argv.slice(2).includes('--manifest-src');
// 05b-3: `--rustfs-probe` additionally runs the local-RustFS probe (a fresh scratch bucket is created and deleted; the
// existing keyif-catalog bucket and every other bucket are never touched). Credentials come from the repo .env.
const rustfsProbe = process.argv.slice(2).includes('--rustfs-probe');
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
const id = randomUUID().replaceAll('-', '');
const scratch = `cv2_05b_migration_${id}`;
const output = `/private/tmp/cv2-05b-2-${id}`;
mkdirSync(output, { mode: 0o700 });
const migrationRoot = join(repo, 'apps/api/prisma/migrations');
const migrations = readdirSync(migrationRoot, { withFileTypes: true })
  .filter((x) => x.isDirectory() && /^\d/.test(x.name))
  .map((x) => x.name)
  .sort();
// The runner proves the 05b-2 migration (the last one it knows) on its scratch DB. Later, strictly additive migrations
// may exist in the directory; they are never applied to the scratch DB and need only exist (prisma migrate deploy applies
// whatever is pending to e2e only, as before).
const latest = '20261028090000_catalog_import_provenance';
const latestIndex = migrations.indexOf(latest);
if (latestIndex < 0) throw new Error('05b-2 migration missing');
const scratchMigrations = migrations.slice(0, latestIndex + 1);
const sql = (name) => readFileSync(join(migrationRoot, name, 'migration.sql'), 'utf8');
const digest = (text) => createHash('sha256').update(text).digest('hex');
async function fingerprint(db) {
  const rows = await db.query(
    "SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename NOT LIKE 'catalog_%' ORDER BY tablename",
  );
  const values = {};
  for (const { tablename } of rows.rows) {
    if (!/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(tablename)) throw new Error('Unsafe table name');
    values[tablename] = (
      await db.query(
        `SELECT md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text)::text,'[]')) AS hash FROM "${tablename}" t`,
      )
    ).rows[0].hash;
  }
  return values;
}
(async () => {
  const e2e = new Client({ connectionString: url.href, connectionTimeoutMillis: 5000 });
  let created = false,
    scratchDb;
  const evidence = {
    directory: output,
    database: 'keyif_catalog_e2e',
    scratch,
    scratchDropped: false,
  };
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
      await e2e.query(
        'SELECT migration_name,checksum,finished_at,rolled_back_at FROM _prisma_migrations',
      )
    ).rows;
    for (const m of scratchMigrations) {
      const applied = history.filter(
        (r) => r.migration_name === m && r.finished_at && !r.rolled_back_at,
      );
      if (m === latest && applied.length === 0) continue; // 05b-2 may still be pending: migrate deploy applies it below
      if (applied.length !== 1 || applied[0].checksum !== digest(sql(m)))
        throw new Error(`Prior migration not ready: ${m}`);
    }
    if (history.some((r) => !r.finished_at && !r.rolled_back_at))
      throw new Error('Unresolved migration history');
    // Scratch is created only by this process, never reused; identifier is a fixed prefix + UUID hex.
    await e2e.query(`CREATE DATABASE "${scratch}"`);
    created = true;
    const scratchUrl = new URL(url);
    scratchUrl.pathname = `/${scratch}`;
    scratchDb = new Client({ connectionString: scratchUrl.href });
    await scratchDb.connect();
    for (const m of scratchMigrations.slice(0, -1)) await scratchDb.query(sql(m));
    await scratchDb.query(
      "CREATE TABLE cv2_preservation_probe(id text PRIMARY KEY,payload jsonb NOT NULL); INSERT INTO cv2_preservation_probe VALUES ('kept','{\"unchanged\":true}')",
    );
    const before = await fingerprint(scratchDb);
    await scratchDb.query(sql(latest));
    const after = await fingerprint(scratchDb);
    if (JSON.stringify(before) !== JSON.stringify(after))
      throw new Error('Scratch migration rewrote existing rows');
    evidence.scratchMigration = { migrations: scratchMigrations.length, laterMigrationsIgnored: migrations.length - scratchMigrations.length, before, after, preserved: true };
    // Owner runbook step D.2: the cleanup SQL rehearsed on this scratch database (never on keyif_catalog).
    evidence.cleanupRehearsal = await require('./cleanup-demo-rehearsal.cjs')(scratchDb, scratch);
    await scratchDb.end();
    scratchDb = undefined;
    // Prisma applies only the new migration after the complete preceding-history check. No seed/reset.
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
      { cwd: repo, env, encoding: 'utf8' },
    );
    writeFileSync(join(output, 'migration.log'), migrate.stdout + migrate.stderr, { mode: 0o600 });
    if (migrate.status !== 0)
      throw new Error(`E2E migration failed; see private migration.log (exit ${migrate.status})`);
    const run = spawnSync(
      'pnpm',
      [
        '--filter',
        '@keyif/worker',
        'exec',
        'vitest',
        'run',
        '--config',
        'vitest.catalog-import.config.ts',
      ],
      {
        cwd: repo,
        env: {
          ...env,
          CV2_05B_DB_REVIEWED: '1',
          CV2_05B_RUN_DIR: output,
          CV2_05B_LEGACY_SEED: legacySeed ? '1' : '0',
          CV2_05B_MANIFEST_SRC: manifestSrc ? '1' : '0',
          ...(rustfsProbe
            ? {
                CV2_05B_RUSTFS_PROBE: '1',
                CV2_05B_RUSTFS_ENDPOINT: input.S3_ENDPOINT,
                CV2_05B_RUSTFS_KEY: input.S3_ACCESS_KEY_ID,
                CV2_05B_RUSTFS_SECRET: input.S3_SECRET_ACCESS_KEY,
                CV2_05B_RUSTFS_REGION: input.S3_REGION || 'us-east-1',
              }
            : {}),
          NODE_ENV: 'test',
        },
        encoding: 'utf8',
      },
    );
    writeFileSync(join(output, 'db-check.log'), run.stdout + run.stderr, { mode: 0o600 });
    evidence.dbCheckExit = run.status;
    evidence.legacySeedRequested = legacySeed;
    evidence.manifestSrc = manifestSrc;
    evidence.rustfsProbeRequested = rustfsProbe;
    if (run.status !== 0)
      throw new Error(`DB-check failed; see private db-check.log (exit ${run.status})`);
  } finally {
    if (scratchDb) await scratchDb.end();
    if (created) {
      await e2e.query(`DROP DATABASE "${scratch}"`);
      evidence.scratchDropped = true;
    }
    await e2e.end();
    writeFileSync(join(output, 'runner-evidence.json'), JSON.stringify(evidence, null, 2) + '\n', {
      mode: 0o600,
    });
    console.log(
      JSON.stringify({
        directory: output,
        scratchDropped: evidence.scratchDropped,
        dbCheckExit: evidence.dbCheckExit,
      }),
    );
  }
})().catch((error) => {
  console.error(`CV2-05b-2 runner failed: ${error.message}`);
  process.exitCode = 1;
});
