'use strict';
/* global fetch, AbortSignal, setTimeout */
/**
 * Reviewed CV2-16b1a runner (spec docs/tasks/catalog/CV2-16b1a-surface-apply-paint.md §9.2-9.5).
 *
 *   CV216B_ENV_FILE=/path/to/.env node apps/worker/test/run-catalog-surface.cjs
 *
 * Writes ONLY databases named keyif_cv216_scratch_<8 hex> that it creates and drops (verified gone at the end). DATABASE_URL (environment or the
 * env file) supplies only the local host and credentials (loopback, port 5432); the administrative connection goes to the maintenance database
 * `postgres` and issues CREATE/DROP of the scratch names only. It never connects to keyif, keyif_catalog, keyif_catalog_e2e, keyif_mobile*,
 * keyif_editor. Storage: the local MinIO bucket `keyif-catalog` (the 60 content-addressed thumbnails; nothing is deleted). Servers: the API on
 * 3101 (Redis DB 6) and the web dev server on 5274, both started here and stopped at the end; the Redis DB 6 keys this run created under the API's own `bull:` prefix are removed.
 *
 * Phases
 *  M4    scratch A, SQL-built up to the migration before M4, with seed/bulk/family/object fixture rows: guards (unexpected CHECK names, a second
 *        source CHECK, an extra CHECK touching source, a mutated postcondition: each RAISEs, rolled back); M4 forward: every pre-existing row equal
 *        (catalog_source_products compared without the new NULL column), constraint set as specified; the `--|` inverse restores the pre-M4
 *        fingerprint and constraint definitions; the inverse refuses while a surface row exists.
 *  MAIN  scratch B, `prisma migrate deploy` + bootstrap: (1) the API e2e files in-process (shared verdict parity, paint list/detail/credits,
 *        bind-owner), (2) test/catalog-surface.db-check.ts (the importer through its CLI), (3) API 3101 HTTP checks (asserts its database is the
 *        scratch one, never keyif_catalog_e2e), (4) Playwright web 5274 → API 3101, desktop and mobile, around `deactivate --wave`.
 * CV216B_PHASES=M4,MAIN (default both); CV216B_SKIP_PLAYWRIGHT=1 skips (4); CV216B_SKIP_API=1 runs only the DB-check of MAIN (mutation runs). Evidence goes to a private 0700 directory.
 *
 * CV2-16b1b (`--set w1b`, spec docs/tasks/catalog/CV2-16b1b-surfaces-texture.md §9.3-9.5): after the W1a steps of MAIN (seed, bulk + family and W1a
 * batches present) the W1b phase runs on the same scratch database: (2b) test/catalog-surface-w1b.db-check.ts (the fixture W1b set through the importer
 * CLI: verify → plan → upload → canary → --after-canary → report → NOOP → deactivate/reactivate --wave → rollback --batch with a design on a variant and
 * an admin-added variant → re-apply; faults), (3b) API 3101 HTTP checks, (4b) Playwright e2e/surface-textured-cv216.spec.ts desktop + mobile around the
 * fixture wave's `deactivate --wave` (test/support/surface-w1b-cli.ts). With `--set w1b` the default phases are MAIN only;
 * CV216B_SKIP_W1A_PLAYWRIGHT=1 skips only the W1a paint Playwright step (the W1a DB-check and HTTP checks still run first).
 */
const { createRequire } = require('node:module');
const { join, resolve } = require('node:path');
const { mkdirSync, writeFileSync, readFileSync, readdirSync } = require('node:fs');
const { randomBytes } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { tmpdir } = require('node:os');

const workerRoot = resolve(__dirname, '..');
const repo = resolve(workerRoot, '../..');
const apiRoot = join(repo, 'apps/api');
const webRoot = join(repo, 'apps/web');
const req = createRequire(join(workerRoot, 'package.json'));
const { Client } = req('pg');
const Redis = req('ioredis').default ?? req('ioredis');
const input = { ...process.env };
req('dotenv').config({
  path: [join(repo, '.env'), process.env.CV216B_ENV_FILE ?? ''].filter(Boolean),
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
/** The only Redis keys the API writes here: BullMQ's default `bull:` prefix (rate limiting is off). Only new keys of it are removed. */
const API_REDIS_PATTERN = 'bull:*';
const PUBLIC_URL = 'http://localhost:9000/keyif-catalog';
const M4 = '20261102130000_catalog_surface_provenance';
const setArg = process.argv.indexOf('--set');
const SET = setArg >= 0 ? process.argv[setArg + 1] : 'w1a';
if (SET !== 'w1a' && SET !== 'w1b') throw new Error('--set must be w1a or w1b');
const phases = new Set((input.CV216B_PHASES || (SET === 'w1b' ? 'MAIN' : 'M4,MAIN')).split(','));
const out = join(tmpdir(), `cv216b-${randomBytes(6).toString('hex')}`);
mkdirSync(out, { mode: 0o700 });
const evidence = { directory: out, scratch: [], dropped: {} };
const log = (line) => console.log(line);
const must = (ok, message) => {
  if (!ok) throw new Error(message);
};
const children = [];

/* ------------------------------------------------------------------------------------------------ helpers */

async function connect(name) {
  must(SCRATCH.test(name), `refusing ${name}`);
  const c = new Client({ connectionString: urlFor(name), connectionTimeoutMillis: 5000 });
  await c.connect();
  const db = (await c.query('SELECT current_database() AS db')).rows[0].db;
  must(db === name, 'connected to an unexpected database');
  return c;
}
const migrationDirs = () =>
  readdirSync(join(apiRoot, 'prisma/migrations'))
    .filter((d) => /^\d/.test(d))
    .sort();
const migrationSql = (dir) =>
  readFileSync(join(apiRoot, 'prisma/migrations', dir, 'migration.sql'), 'utf8');
const inverseSql = () =>
  migrationSql(M4)
    .split('\n')
    .filter((l) => l.startsWith('--| '))
    .map((l) => l.slice(4))
    .join('\n');
async function tableFingerprints(c, overrides = {}) {
  const tables = (
    await c.query(
      "SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename<>'_prisma_migrations' ORDER BY 1",
    )
  ).rows.map((r) => r.tablename);
  const result = {};
  for (const t of tables) {
    const expr = overrides[t] ?? 'to_jsonb(x)';
    result[t] = (
      await c.query(
        `SELECT count(*)::int AS n, md5(coalesce(string_agg((${expr})::text, '|' ORDER BY (${expr})::text), '')) AS h FROM "${t}" x`,
      )
    ).rows[0];
  }
  return result;
}
const constraintDefs = async (c) =>
  (
    await c.query(
      "SELECT conrelid::regclass::text AS t, conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid::regclass::text IN ('catalog_source_products','catalog_import_batches') ORDER BY 1,2",
    )
  ).rows;
async function expectRaise(c, label, statements, pattern) {
  await c.query('BEGIN');
  try {
    for (const s of statements) await c.query(s);
  } catch (error) {
    await c.query('ROLLBACK');
    must(pattern.test(error.message), `${label}: raised "${error.message}", expected ${pattern}`);
    return error.message;
  }
  await c.query('ROLLBACK');
  throw new Error(`${label}: M4 did not raise`);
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
/** Everything the API needs, from the env file, with every target overridden to the scratch stack. */
const apiEnv = (database) => ({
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
  JWT_ACCESS_SECRET: input.JWT_ACCESS_SECRET || 'cv216b-access-secret-not-real',
  JWT_REFRESH_SECRET: input.JWT_REFRESH_SECRET || 'cv216b-refresh-secret-not-real',
  JWT_ACCESS_TTL: '15m',
  JWT_REFRESH_TTL: '30d',
  S3_ENDPOINT: input.S3_ENDPOINT || 'http://localhost:9000',
  S3_REGION: 'auto',
  S3_BUCKET: 'keyif-catalog',
  S3_ACCESS_KEY_ID: input.S3_ACCESS_KEY_ID || '',
  S3_SECRET_ACCESS_KEY: input.S3_SECRET_ACCESS_KEY || '',
  S3_FORCE_PATH_STYLE: 'true',
  ASSET_PUBLIC_URL: PUBLIC_URL,
  MAIL_PROVIDER: 'noop',
  MAIL_FROM: 'Keyif <no-reply@keyif.local>',
  MAPTILER_API_KEY: '',
  PLAN_FREE_USER_ROOMS: '5',
  PLAN_FREE_USER_DESIGNS: '5',
  PLAN_FREE_USER_PLACEMENTS: '50',
  PLAN_FREE_VENDOR_LISTINGS: '10',
  ASSET_MAX_TRIANGLES: '50000',
  ASSET_MAX_FILE_BYTES: '5242880',
  ASSET_MAX_TEXTURE_PX: '2048',
  ADMIN_EMAIL: 'admin@keyif.local',
  ADMIN_PASSWORD: 'cv216b-admin-not-used',
  BLENDER_MODE: 'off',
  WORKER_CONCURRENCY: '1',
  WORKER_TMP_DIR: './tmp',
});
const importerEnv = (database) => ({
  ...baseEnv(),
  DATABASE_URL: urlFor(database),
  CATALOG_IMPORT_SCRATCH_DB: database,
  S3_ENDPOINT: input.S3_ENDPOINT || 'http://localhost:9000',
  S3_REGION: 'auto',
  S3_BUCKET: 'keyif-catalog',
  S3_ACCESS_KEY_ID: input.S3_ACCESS_KEY_ID || '',
  S3_SECRET_ACCESS_KEY: input.S3_SECRET_ACCESS_KEY || '',
  S3_FORCE_PATH_STYLE: 'true',
  ASSET_PUBLIC_URL: PUBLIC_URL,
});
function importer(database, args) {
  const r = run(
    'node',
    [
      '--import',
      'tsx',
      'src/catalog-import/cli.ts',
      ...args,
      '--kind',
      'surface',
      '--profile',
      'scratch',
    ],
    {
      cwd: workerRoot,
      env: importerEnv(database),
    },
  );
  const lines = r.output
    .split('\n')
    .filter((l) => l.startsWith('{'))
    .map((l) => JSON.parse(l));
  return { status: r.status, lines, output: r.output };
}
async function waitFor(url, label, ms = 90_000) {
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
async function getJson(path, headers = {}) {
  const r = await fetch(`http://localhost:${API_PORT}${path}`, { headers });
  return { status: r.status, body: r.status === 204 ? null : await r.json().catch(() => null) };
}

/* ------------------------------------------------------------------------------------------------ M4 */

async function phaseM4(admin) {
  const name = scratchName();
  await admin.query(`CREATE DATABASE "${name}"`);
  evidence.scratch.push(name);
  const c = await connect(name);
  try {
    const dirs = migrationDirs();
    const before = dirs.slice(0, dirs.indexOf(M4));
    // M4 is replayed on a copy built up to the migration before it; later migrations (M5 and on) are not applied here.
    must(dirs.includes(M4) && before.length > 0, `M4 ${M4} missing from the migration directory`);
    for (const d of before) await c.query(migrationSql(d));
    // Fixtures of every importer kind (rows M4 must leave untouched).
    await c.query(`
      INSERT INTO plan_definitions (id, audience, code, name) VALUES ('p1','VENDOR','vendor_free','Vendor free');
      INSERT INTO users (id,email,password_hash,role,name,email_verified,updated_at) VALUES ('u1','renoda-studyo@renoda.invalid','x','VENDOR_USER','Renoda Stüdyo',true,now());
      INSERT INTO vendor_profiles (id,user_id,company_name,slug,tax_id,plan_id,status,updated_at) VALUES ('v1','u1','Renoda Stüdyo','renoda-studyo','import-v1','p1','APPROVED',now());
      INSERT INTO catalog_import_batches (id,kind,status,profile,tool_commit,plan_sha256,upload_plan_sha256,manifests_sha256,registry_sha256,report_sha256,selection_sha256,counts)
        VALUES ('b-seed','SEED','APPLIED','e2e','abc1234',repeat('a',64),repeat('a',64),repeat('a',64),repeat('a',64),repeat('a',64),repeat('a',64),'{}'),
               ('b-bulk','BULK_ABO','APPLIED','e2e','abc1234',repeat('b',64),repeat('b',64),repeat('b',64),repeat('b',64),repeat('b',64),repeat('b',64),'{"canary":true}'),
               ('b-att','FAMILY_ATTACH','APPLIED','e2e','abc1234',repeat('c',64),repeat('c',64),repeat('c',64),repeat('c',64),repeat('c',64),repeat('c',64),'{}');
      INSERT INTO catalog_import_vendors (id,batch_id,slug,user_id,vendor_profile_id) VALUES ('iv1','b-seed','renoda-studyo','u1','v1');
      INSERT INTO products (id,vendor_id,category_id,name,slug,price,width,depth,height,status,updated_at)
        SELECT 'p-seed','v1',id,'Seed sofa','seed-sofa',100,1,1,1,'ACTIVE',now() FROM categories WHERE slug='kanepe';
      INSERT INTO products (id,vendor_id,category_id,name,slug,price,width,depth,height,status,updated_at)
        SELECT 'p-bulk','v1',id,'Bulk chair','bulk-chair',50,1,1,1,'ACTIVE',now() FROM categories WHERE slug='sandalye';
      INSERT INTO assets_3d (id,product_id,tier,source_format,updated_at) VALUES ('a-seed','p-seed','TIER1_TEAM','GLB',now()),('a-bulk','p-bulk','TIER1_TEAM','GLB',now());
      INSERT INTO catalog_source_products (id,batch_id,source,product_key,family_original_key,product_id)
        VALUES ('sp-seed','b-seed','renoda-fixture','renoda-fixture:family:' || repeat('1',32),NULL,'p-seed'),
               ('sp-bulk','b-bulk','abo','abo:family:' || repeat('2',32),'orig','p-bulk');
      INSERT INTO catalog_source_models (id,batch_id,source_product_id,product_id,model_key,asset_id,category_slug,mount,record_sha256,licence,attribution,licence_id,licence_url,author,changes,scale_evidence,derivation)
        VALUES ('m-seed','b-seed','sp-seed','p-seed','renoda-fixture:model:s','a-seed','kanepe','floor',repeat('d',64),'{}','a','CC0-1.0','https://x','a','none','fixture','{}'),
               ('m-bulk','b-bulk','sp-bulk','p-bulk','abo:model:b','a-bulk','sandalye','floor',repeat('e',64),'{}','a','CC-BY-4.0','https://x','a','none','fixture','{}');
      INSERT INTO product_families (id,vendor_id) VALUES ('f1','v1');
      INSERT INTO product_family_members (product_id,family_id,label,axis,is_default,sort_order) VALUES ('p-bulk','f1','A','COLOUR',true,0);
      INSERT INTO catalog_source_families (id,batch_id,source,product_key,family_id,anchor_product_id) VALUES ('sf1','b-att','abo','abo:family:' || repeat('2',32),'f1','p-bulk');
    `);
    const m4 = migrationSql(M4);
    const guards = {};
    guards.unexpectedName = await expectRaise(
      c,
      'renamed key CHECK',
      [
        'ALTER TABLE catalog_source_products RENAME CONSTRAINT catalog_source_products_check TO custom_key_check',
        m4,
      ],
      /unexpected CHECK names/,
    );
    guards.secondSourceCheck = await expectRaise(
      c,
      'second source CHECK',
      ["ALTER TABLE catalog_source_products ADD CONSTRAINT extra_source CHECK (source <> '')", m4],
      /expected exactly one CHECK/,
    );
    guards.missingKeyCheck = await expectRaise(
      c,
      'key CHECK missing',
      ['ALTER TABLE catalog_source_products DROP CONSTRAINT catalog_source_products_check', m4],
      /expected exactly one CHECK/,
    );
    guards.extraTouching = await expectRaise(
      c,
      'extra CHECK touching source',
      [
        'ALTER TABLE catalog_source_products ADD CONSTRAINT extra_mixed CHECK (source <> family_original_key)',
        m4,
      ],
      /unexpected CHECK touches source/,
    );
    guards.mutatedPostcondition = await expectRaise(
      c,
      'postcondition (mutated M4: key CHECK under another name)',
      [
        m4.replace(
          'ADD CONSTRAINT catalog_source_products_key_check',
          'ADD CONSTRAINT catalog_source_products_key_check2',
        ),
      ],
      /postcondition failed/,
    );
    guards.mutatedKindAssertion = await expectRaise(
      c,
      'kind assertion (mutated M4: a second kind CHECK)',
      [
        m4.replace(
          "SET LOCAL lock_timeout = '10s';",
          "SET LOCAL lock_timeout = '10s'; ALTER TABLE catalog_import_batches ADD CONSTRAINT kind_extra CHECK (kind <> '');",
        ),
      ],
      /exactly one kind CHECK/,
    );
    const csp = { catalog_source_products: "to_jsonb(x) - 'record_sha256'" };
    const fp0 = await tableFingerprints(c);
    const defs0 = await constraintDefs(c);
    await c.query(`BEGIN; ${m4} COMMIT;`);
    const fp1 = await tableFingerprints(c, csp);
    const defs1 = await constraintDefs(c);
    const changed = Object.keys(fp0).filter(
      (t) => JSON.stringify(fp0[t]) !== JSON.stringify(fp1[t]),
    );
    const added = Object.keys(fp1).filter((t) => !fp0[t]);
    const nullSha = (
      await c.query(
        'SELECT count(*)::int AS n FROM catalog_source_products WHERE record_sha256 IS NOT NULL',
      )
    ).rows[0].n;
    must(changed.length === 0, `M4 changed pre-existing rows of ${changed.join(', ')}`);
    must(
      JSON.stringify(added) === JSON.stringify(['catalog_source_textures']),
      `M4 added tables ${added}`,
    );
    must(nullSha === 0, 'record_sha256 must be NULL for every existing row');
    const cspDefs = defs1
      .filter((d) => d.t === 'catalog_source_products' && d.conname.endsWith('check'))
      .map((d) => d.conname);
    must(
      JSON.stringify(cspDefs) ===
        JSON.stringify([
          'catalog_source_products_key_check',
          'catalog_source_products_record_sha256_check',
          'catalog_source_products_source_check',
        ]),
      `CHECKs after M4: ${cspDefs}`,
    );
    // The inverse refuses while a surface row exists, then restores the pre-M4 state.
    const refusal = await expectRaise(
      c,
      'inverse with a surface batch',
      [
        "INSERT INTO catalog_import_batches (id,kind,status,profile,tool_commit,plan_sha256,upload_plan_sha256,manifests_sha256,registry_sha256,report_sha256,selection_sha256,counts) VALUES ('b-s','BULK_SURFACE','APPLIED','scratch','abc1234',repeat('f',64),repeat('f',64),repeat('f',64),repeat('f',64),repeat('f',64),repeat('f',64),'{}')",
        inverseSql(),
      ],
      /surface rows exist/,
    );
    // The inverse also forgets M4 in the migration history (a minimal stand-in table: this copy is SQL-built, not by Prisma).
    await c.query('CREATE TABLE IF NOT EXISTS _prisma_migrations (migration_name text NOT NULL)');
    await c.query('INSERT INTO _prisma_migrations (migration_name) VALUES ($1)', [M4]);
    await c.query(`BEGIN; ${inverseSql()} COMMIT;`);
    must(
      (
        await c.query(
          'SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = $1',
          [M4],
        )
      ).rows[0].n === 0,
      'the inverse left M4 in _prisma_migrations',
    );
    const fp2 = await tableFingerprints(c);
    const defs2 = await constraintDefs(c);
    must(
      JSON.stringify(fp2) === JSON.stringify(fp0),
      'the inverse did not restore the pre-M4 rows',
    );
    must(
      JSON.stringify(defs2) === JSON.stringify(defs0),
      'the inverse did not restore the pre-M4 constraints',
    );
    // M4 forward again after the inverse (the live path stays repeatable on a rehearsal copy).
    await c.query(`BEGIN; ${m4} COMMIT;`);
    must(
      JSON.stringify(await constraintDefs(c)) === JSON.stringify(defs1),
      'M4 after its inverse differs',
    );
    evidence.m4 = {
      database: name,
      migrationsBeforeM4: before.length,
      tables: Object.keys(fp0).length,
      preExistingRows: Object.fromEntries(
        Object.entries(fp0)
          .filter(([, v]) => v.n)
          .map(([k, v]) => [k, v.n]),
      ),
      changedTables: changed,
      addedTables: added,
      constraintsAfter: defs1.filter((d) => d.t === 'catalog_source_products'),
      guards,
      inverseRefusal: refusal,
      inverseRestores: true,
    };
    log(
      `PASS M4: ${before.length} migrations SQL-built, ${Object.keys(fp0).length} tables, rows unchanged, 6 guards raise, inverse restores`,
    );
  } finally {
    await c.end();
  }
}

/* ------------------------------------------------------------------------------------------------ MAIN */

const VENDOR_PAINT = 'Satıcı Test Boyası Zeytin';
/** A vendor-owned LITRE paint (an ordinary APPROVED vendor, not importer-bound): relief applies, no "Tahmini". */
async function insertVendorPaint(db) {
  await db.query(`
    INSERT INTO users (id,email,password_hash,role,name,email_verified,updated_at) VALUES ('cv216b-vu','cv216b-vendor@test.local','x','VENDOR_USER','Test vendor',true,now());
    INSERT INTO vendor_profiles (id,user_id,company_name,slug,tax_id,plan_id,status,updated_at)
      SELECT 'cv216b-v','cv216b-vu','Test Boya Ltd','test-boya-ltd','1111111111',id,'APPROVED',now() FROM plan_definitions WHERE code='vendor_free';
    BEGIN;
    INSERT INTO products (id,vendor_id,category_id,name,slug,price,currency,width,depth,height,kind,anchor_type,status,updated_at)
      SELECT 'cv216b-vp','cv216b-v',id,'${VENDOR_PAINT}','satici-test-boyasi',420,'TRY',1,1,0.01,'SURFACE','WALL','ACTIVE',now() FROM categories WHERE slug='boya';
    INSERT INTO product_surface_specs (product_id,targets,price_unit,repeat_width,repeat_height,paint_hex,paint_code,coverage_m2_per_litre,coats)
      VALUES ('cv216b-vp',ARRAY['WALL','CEILING']::"SurfaceTarget"[],'LITRE',1,1,'#6f6f45','V-1',10,2);
    COMMIT;
    UPDATE products SET moderated_version=content_version, moderated_at=now() WHERE id='cv216b-vp';
  `);
}

async function phaseMain(admin) {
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
  log(`PASS MAIN setup: ${name} migrated (head incl. M4) and bootstrapped`);

  // (1) API e2e in-process on the scratch database (before the importer fixtures bind both importer slugs).
  const skipApi = input.CV216B_SKIP_API === '1';
  if (!skipApi) {
    const e2e = run(
      'pnpm',
      [
        'exec',
        'vitest',
        'run',
        '--config',
        'vitest.e2e.config.ts',
        'test/surface-shared-parity.e2e.ts',
        'test/catalog-surface-paint.e2e.ts',
        'test/admin-vendor-bind-owner.e2e.ts',
        'test/catalog-credits.e2e.ts',
      ],
      { cwd: apiRoot, env: apiEnv(name) },
    );
    writeFileSync(join(out, 'api-e2e.log'), e2e.output, { mode: 0o600 });
    evidence.apiE2e = (e2e.output.match(/Tests\s+.*$/m) || [''])[0].trim();
    must(e2e.status === 0, `API e2e failed (${evidence.apiE2e}); see ${out}/api-e2e.log`);
    log(`PASS MAIN (1) API e2e in-process: ${evidence.apiE2e}`);
  } else log('SKIP MAIN (1) API e2e (CV216B_SKIP_API=1)');

  // (2) The importer DB-check.
  const check = run(
    'pnpm',
    ['exec', 'vitest', 'run', '--config', 'vitest.catalog-surface.config.ts'],
    {
      cwd: workerRoot,
      env: {
        ...baseEnv(),
        NODE_ENV: 'test',
        CV216B_DB_REVIEWED: '1',
        CV216B_SCRATCH_URL: scratchUrl,
        CV216B_S3_ENDPOINT: input.S3_ENDPOINT || 'http://localhost:9000',
        CV216B_S3_ACCESS_KEY_ID: input.S3_ACCESS_KEY_ID || '',
        CV216B_S3_SECRET_ACCESS_KEY: input.S3_SECRET_ACCESS_KEY || '',
      },
    },
  );
  writeFileSync(join(out, 'db-check.log'), check.output, { mode: 0o600 });
  evidence.dbCheck = (check.output.match(/Tests\s+.*$/m) || [''])[0].trim();
  evidence.dbCheckEvidence = (check.output.match(/CV216B evidence (.*)$/m) || [])[1];
  must(check.status === 0, `DB-check failed (${evidence.dbCheck}); see ${out}/db-check.log`);
  log(`PASS MAIN (2) importer DB-check: ${evidence.dbCheck}`);

  if (skipApi) {
    log('SKIP MAIN (3)/(4) API and Playwright (CV216B_SKIP_API=1)');
    return;
  }
  // (3) API on 3101 against the scratch database.
  must(await portFree(API_PORT), `port ${API_PORT} is busy`);
  const env = apiEnv(name);
  must(
    !env.DATABASE_URL.includes('keyif_catalog_e2e') && env.DATABASE_URL.includes(`/${name}?`),
    'API database is not the scratch one',
  );
  start('api', 'node', ['dist/main.js'], { cwd: apiRoot, env });
  await waitFor(`http://localhost:${API_PORT}/api/v1/health`, 'API 3101');
  const db = await connect(name);
  try {
    const surfaces = await getJson('/api/v1/products?kind=SURFACE&pageSize=60');
    must(surfaces.body.total === 60, `kind=SURFACE total ${surfaces.body.total}`);
    must(
      surfaces.body.items.every((p) => p.priceUnit === 'LITRE' && p.priceIndicative === true),
      'list: LITRE + priceIndicative',
    );
    const objects = await getJson('/api/v1/products?kind=OBJECT&pageSize=60');
    must(
      !objects.body.items.some((p) => /İç Cephe Boyası/.test(p.name)),
      'kind=OBJECT shows a paint',
    );
    const anyKind = await getJson(
      `/api/v1/products?pageSize=60&q=${encodeURIComponent('iç cephe boyası')}`,
    );
    must(anyKind.body.total >= 60, `search reaches the paints (${anyKind.body.total})`);
    const slug = surfaces.body.items.find((p) => p.name === 'İç Cephe Boyası – Kar Beyazı').slug;
    const detail = await getJson(`/api/v1/products/${slug}`);
    must(
      detail.body.kind === 'SURFACE' &&
        detail.body.surface.priceUnit === 'LITRE' &&
        detail.body.priceIndicative === true,
      'detail',
    );
    must(
      detail.body.surface.paintCode === 'RS-001' && detail.body.surface.coverageM2PerLitre === 10,
      'detail spec',
    );
    const credits = await getJson('/api/v1/credits');
    const tg = credits.body.textureGroups.find((g) => g.source === 'ambientcg');
    must(
      tg && tg.productCount === 60 && tg.licenceId === 'CC0-1.0',
      `textureGroups ${JSON.stringify(credits.body.textureGroups)}`,
    );
    must(
      credits.body.textureGroups.every((g) => !g.source.startsWith('renoda')),
      'renoda-* texture credited',
    );
    must(
      Array.isArray(credits.body.groups) &&
        credits.body.groups.every((g) =>
          ['abo', 'renoda-fixture', 'renoda-sam3d'].includes(g.source),
        ),
      'groups changed',
    );
    const pc = await getJson(`/api/v1/products/${slug}/credits`);
    must(
      pc.body.textures.some((t) => t.source === 'ambientcg') &&
        pc.body.textures.every((t) => !t.source.startsWith('renoda')) &&
        Array.isArray(pc.body.models),
      'product credits',
    );
    // An INACTIVE paint is absent: the latest non-canary batch off, then on again.
    const b = (
      await db.query(
        "SELECT id,plan_sha256,(counts->>'create')::int AS n FROM catalog_import_batches WHERE kind='BULK_SURFACE' AND status='APPLIED' AND counts->>'canary'='false' ORDER BY created_at DESC LIMIT 1",
      )
    ).rows[0];
    const ack = [
      '--plan-sha256',
      b.plan_sha256,
      '--ack',
      b.plan_sha256.slice(0, 12),
      '--yes',
      '--batch',
      b.id,
    ];
    must(importer(name, ['deactivate', ...ack]).status === 0, 'deactivate --batch');
    const after = await getJson('/api/v1/products?kind=SURFACE&pageSize=60');
    const inactiveCredits = await getJson('/api/v1/credits');
    const inactiveSlug = (
      await db.query("SELECT slug FROM products WHERE kind='SURFACE' AND status='INACTIVE' LIMIT 1")
    ).rows[0].slug;
    const gone = await getJson(`/api/v1/products/${inactiveSlug}`);
    must(after.body.total === 60 - b.n, `INACTIVE still listed (${after.body.total})`);
    must(
      inactiveCredits.body.textureGroups.find((g) => g.source === 'ambientcg').productCount ===
        60 - b.n,
      'INACTIVE still credited',
    );
    must(gone.status === 404, `INACTIVE detail ${gone.status}`);
    must(importer(name, ['reactivate', ...ack]).status === 0, 'reactivate --batch');
    must(
      (await getJson('/api/v1/products?kind=SURFACE&pageSize=60')).body.total === 60,
      'reactivate',
    );
    evidence.http = {
      surfaceTotal: 60,
      objectListHasPaint: false,
      searchBoyasTotal: anyKind.body.total,
      detail: {
        slug,
        priceUnit: detail.body.surface.priceUnit,
        priceIndicative: detail.body.priceIndicative,
        price: detail.body.price,
      },
      textureGroups: credits.body.textureGroups,
      modelGroups: credits.body.groups.map((g) => [g.source, g.productCount]),
      inactive: { batchProducts: b.n, listed: after.body.total, detail: gone.status },
    };
    log(`PASS MAIN (3) API 3101: ${JSON.stringify(evidence.http).slice(0, 300)}`);

    // (4) Playwright on web 5274 → API 3101.
    if (input.CV216B_SKIP_PLAYWRIGHT === '1') {
      log('SKIP MAIN (4) Playwright (CV216B_SKIP_PLAYWRIGHT=1)');
      if (SET === 'w1b') await phaseW1b(name, db, false);
      return;
    }
    // The owner's runbook step 7 (inquiry on), done here directly on the scratch database.
    await db.query(
      `UPDATE vendor_profiles SET contact_prefs = jsonb_set(contact_prefs, '{inquiry}', 'true') WHERE slug='renoda-studyo'`,
    );
    must(await portFree(WEB_PORT), `port ${WEB_PORT} is busy`);
    start('web', 'pnpm', ['exec', 'vite', '--port', String(WEB_PORT), '--strictPort'], {
      cwd: webRoot,
      env: {
        ...baseEnv(),
        WEB_DEV_PORT: String(WEB_PORT),
        WEB_DEV_API_PROXY: `http://localhost:${API_PORT}`,
      },
    });
    await waitFor(`http://localhost:${WEB_PORT}/`, 'web 5274');
    const pw = (phase) =>
      run(
        'pnpm',
        ['exec', 'playwright', 'test', 'e2e/surface-paint-cv216.spec.ts', '--reporter', 'line'],
        {
          cwd: webRoot,
          env: {
            ...baseEnv(),
            E2E_BASE_URL: `http://localhost:${WEB_PORT}`,
            CV216B_PHASE: phase,
            CV216B_STATE_DIR: out,
            CV216B_VENDOR_PAINT: VENDOR_PAINT,
          },
        },
      );
    // CV2-16b1b: CV216B_SKIP_W1A_PLAYWRIGHT=1 (with --set w1b) skips only the W1a paint Playwright step; the web server stays up for W1b.
    if (SET === 'w1b' && input.CV216B_SKIP_W1A_PLAYWRIGHT === '1') {
      log('SKIP MAIN (4) W1a Playwright (CV216B_SKIP_W1A_PLAYWRIGHT=1)');
      await phaseW1b(name, db, true);
      return;
    }
    const apply = pw('apply');
    writeFileSync(join(out, 'playwright-apply.log'), apply.output, { mode: 0o600 });
    must(apply.status === 0, `Playwright apply failed; see ${out}/playwright-apply.log`);
    const loaded = (
      await db.query(
        "SELECT selection_sha256 FROM catalog_import_batches WHERE kind='BULK_SURFACE' LIMIT 1",
      )
    ).rows[0].selection_sha256;
    const waveAck = ['--plan-sha256', loaded, '--ack', loaded.slice(0, 12), '--yes', '--wave'];
    const off = importer(name, ['deactivate', ...waveAck]);
    must(off.status === 0, `deactivate --wave: ${off.output.slice(-300)}`);
    const fallback = pw('fallback');
    writeFileSync(join(out, 'playwright-fallback.log'), fallback.output, { mode: 0o600 });
    must(importer(name, ['reactivate', ...waveAck]).status === 0, 'reactivate --wave');
    must(fallback.status === 0, `Playwright fallback failed; see ${out}/playwright-fallback.log`);
    // Evidence (§8): relief off vs on in the same room, for an imported paint and a vendor-owned (non-importer) paint.
    await insertVendorPaint(db);
    const shots = pw('evidence');
    writeFileSync(join(out, 'playwright-evidence.log'), shots.output, { mode: 0o600 });
    must(shots.status === 0, `Playwright evidence failed; see ${out}/playwright-evidence.log`);
    evidence.playwright = {
      apply: (apply.output.match(/\d+ passed.*$/m) || [''])[0],
      fallback: (fallback.output.match(/\d+ passed.*$/m) || [''])[0],
      evidence: (shots.output.match(/\d+ passed.*$/m) || [''])[0],
      screenshots: readdirSync(out).filter((f) => f.endsWith('.png')),
    };
    log(
      `PASS MAIN (4) Playwright: apply ${evidence.playwright.apply}; fallback ${evidence.playwright.fallback}`,
    );
    if (SET === 'w1b') await phaseW1b(name, db, true);
  } finally {
    await db.end();
  }
}

/* ------------------------------------------------------------------------------------------------ W1B (CV2-16b1b) */

function w1bSwitch(database, mode) {
  const r = run('node', ['--import', 'tsx', 'test/support/surface-w1b-cli.ts', mode], {
    cwd: workerRoot,
    env: importerEnv(database),
  });
  writeFileSync(join(out, `w1b-${mode}.log`), r.output, { mode: 0o600 });
  must(r.status === 0, `W1b ${mode} --wave failed: ${r.output.slice(-300)}`);
}

/** The W1b phase on the MAIN scratch database (API 3101 is up; web 5274 too when `webUp`). */
async function phaseW1b(name, db, webUp) {
  // (2b) The W1b importer DB-check (after the W1a one: every earlier batch kind is present).
  const check = run(
    'pnpm',
    ['exec', 'vitest', 'run', '--config', 'vitest.catalog-surface-w1b.config.ts'],
    {
      cwd: workerRoot,
      env: {
        ...baseEnv(),
        NODE_ENV: 'test',
        CV216B_DB_REVIEWED: '1',
        CV216B_SCRATCH_URL: urlFor(name),
        CV216B_S3_ENDPOINT: input.S3_ENDPOINT || 'http://localhost:9000',
        CV216B_S3_ACCESS_KEY_ID: input.S3_ACCESS_KEY_ID || '',
        CV216B_S3_SECRET_ACCESS_KEY: input.S3_SECRET_ACCESS_KEY || '',
      },
    },
  );
  writeFileSync(join(out, 'db-check-w1b.log'), check.output, { mode: 0o600 });
  evidence.w1bDbCheck = (check.output.match(/Tests\s+.*$/m) || [''])[0].trim();
  evidence.w1bDbCheckEvidence = (check.output.match(/CV216B-W1B evidence (.*)$/m) || [])[1];
  must(
    check.status === 0,
    `W1b DB-check failed (${evidence.w1bDbCheck}); see ${out}/db-check-w1b.log`,
  );
  log(`PASS W1B (2b) importer DB-check: ${evidence.w1bDbCheck}`);

  // (3b) API 3101 (its database is the scratch one, never keyif_catalog_e2e: asserted when it was started).
  const floor = await getJson('/api/v1/products?kind=SURFACE&surfaceTarget=FLOOR&pageSize=60');
  const leaves = new Set(floor.body.items.map((p) => p.category.slug));
  for (const leaf of ['parke', 'tas', 'hali-kaplama', 'beton-mikrocement'])
    must(leaves.has(leaf), `FLOOR list lacks ${leaf}: ${[...leaves]}`);
  must(
    !leaves.has('duvar-kagidi') && !leaves.has('boya'),
    `FLOOR list has a wall-only leaf: ${[...leaves]}`,
  );
  must(
    floor.body.items.every(
      (p) => p.priceUnit === 'M2' && p.priceIndicative === true && p.thumbnailUrl,
    ),
    'FLOOR list: M2, Tahmini and a thumbnail on every card',
  );
  const probe = floor.body.items.find((p) => p.name === 'Meşe Parke Plank – Doğal');
  must(probe, 'probe parquet listed');
  const detail = await getJson(`/api/v1/products/${probe.slug}`);
  const variants = detail.body.variants ?? [];
  must(
    variants.length === 2 &&
      variants.every(
        (v) =>
          v.type === 'MATERIAL' &&
          /^http:\/\/localhost:9000\/keyif-catalog\/catalog\/surfaces\//.test(v.value),
      ),
    `detail variants ${JSON.stringify(variants)}`,
  );
  must(detail.body.images.length === 3, 'detail gallery = product + 2 variant thumbnails');
  must(
    /^http/.test(detail.body.surface.colorMapUrl) && /^http/.test(detail.body.surface.normalMapUrl),
    'detail spec URLs',
  );
  const credits = await getJson('/api/v1/credits');
  const groups = Object.fromEntries(
    credits.body.textureGroups.map((g) => [g.source, g.productCount]),
  );
  must(
    groups.polyhaven === 4 && groups.ambientcg >= 60 + 23,
    `texture groups ${JSON.stringify(groups)}`,
  );
  const pc = await getJson(`/api/v1/products/${probe.slug}/credits`);
  must(
    pc.body.textures.some((t) => t.source === 'ambientcg') &&
      pc.body.textures.every((t) => t.licenceId === 'CC0-1.0'),
    'product credits',
  );
  const ph = floor.body.items.find((p) => p.name === 'Ceviz Parke Plank – Doğal');
  const phc = await getJson(`/api/v1/products/${ph.slug}/credits`);
  must(
    phc.body.textures.some((t) => t.source === 'polyhaven' && /Rob Tuytel/.test(t.author)),
    'Poly Haven credit names the artist',
  );
  const tree = await getJson('/api/v1/categories');
  const slugs = new Set();
  const walk = (nodes) => nodes.forEach((n) => (slugs.add(n.slug), walk(n.children ?? [])));
  walk(tree.body);
  must(
    slugs.has('tavan-kaplama') && !slugs.has('duvar-kaplama'),
    'a 2-card leaf is visible, a 1-card leaf hidden',
  );
  // An INACTIVE product leaves the list and /credits.
  await db.query("UPDATE products SET status='INACTIVE' WHERE id=$1", [ph.id]);
  const inactive = await getJson('/api/v1/credits');
  must(
    !inactive.body.textureGroups.some((g) => g.source === 'polyhaven' && g.productCount === 4),
    'INACTIVE Poly Haven product still credited',
  );
  await db.query("UPDATE products SET status='ACTIVE' WHERE id=$1", [ph.id]);
  evidence.w1bHttp = {
    floorLeaves: [...leaves].sort(),
    floorTotal: floor.body.total,
    textureGroups: groups,
    probe: probe.slug,
  };
  log(`PASS W1B (3b) API 3101: ${JSON.stringify(evidence.w1bHttp)}`);

  if (!webUp) {
    log('SKIP W1B (4b) Playwright');
    return;
  }
  // (4b) Playwright web 5274 → API 3101. The fixture objects are served by the spec itself from this directory (the local bucket does not
  // publish catalog/surfaces/*; live R2 serves the whole bucket through its custom domain).
  const objects = join(out, 'w1b-objects');
  const wrote = run(
    'node',
    ['--import', 'tsx', 'test/support/surface-w1b-cli.ts', 'objects', objects],
    {
      cwd: workerRoot,
      env: baseEnv(),
    },
  );
  must(wrote.status === 0, `W1b fixture objects: ${wrote.output.slice(-300)}`);
  const pw = (phase) =>
    run(
      'pnpm',
      ['exec', 'playwright', 'test', 'e2e/surface-textured-cv216.spec.ts', '--reporter', 'line'],
      {
        cwd: webRoot,
        env: {
          ...baseEnv(),
          E2E_BASE_URL: `http://localhost:${WEB_PORT}`,
          CV216B1B_PHASE: phase,
          CV216B_STATE_DIR: out,
          CV216B1B_OBJECTS_DIR: objects,
        },
      },
    );
  const apply = pw('apply');
  writeFileSync(join(out, 'playwright-w1b-apply.log'), apply.output, { mode: 0o600 });
  must(apply.status === 0, `Playwright W1b apply failed; see ${out}/playwright-w1b-apply.log`);
  w1bSwitch(name, 'deactivate');
  const fallback = pw('fallback');
  writeFileSync(join(out, 'playwright-w1b-fallback.log'), fallback.output, { mode: 0o600 });
  w1bSwitch(name, 'reactivate');
  must(
    fallback.status === 0,
    `Playwright W1b fallback failed; see ${out}/playwright-w1b-fallback.log`,
  );
  evidence.w1bPlaywright = {
    apply: (apply.output.match(/\d+ passed.*$/m) || [''])[0],
    fallback: (fallback.output.match(/\d+ passed.*$/m) || [''])[0],
  };
  log(
    `PASS W1B (4b) Playwright: apply ${evidence.w1bPlaywright.apply}; fallback ${evidence.w1bPlaywright.fallback}`,
  );
}

/* ------------------------------------------------------------------------------------------------ main */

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
    if (phases.has('M4')) await phaseM4(admin);
    if (phases.has('MAIN')) await phaseMain(admin);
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
