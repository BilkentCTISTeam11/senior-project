'use strict';
/* global fetch, AbortSignal, setTimeout */
/**
 * Reviewed CV2-16c1 runner (spec docs/tasks/catalog/CV2-16c1-spot-product.md §6.2-6.5), the pattern of run-catalog-surface.cjs.
 *
 *   CV216C_ENV_FILE=/path/to/.env node apps/worker/test/run-catalog-object.cjs
 *
 * Writes ONLY databases named keyif_cv216_scratch_<8 hex> that it creates and drops (verified gone at the end). DATABASE_URL (environment or the
 * env file) supplies only the local host and credentials (loopback, port 5432); the administrative connection goes to the maintenance database
 * `postgres` and issues CREATE/DROP of the scratch names only. It never connects to keyif, keyif_catalog, keyif_catalog_e2e, keyif_mobile*,
 * keyif_editor. Storage: the local MinIO bucket `keyif-catalog` (the 8 content-addressed objects of the fixture set; nothing is deleted).
 * Servers: the API on 3101 (Redis DB 6) and the web dev server on 5274, both started here and stopped at the end; the Redis DB 6 keys this run
 * created under the API's own `bull:` prefix are removed.
 *
 * Phases
 *  M5    scratch A, SQL-built up to the migration before M5, with seed/bulk/family/surface fixture rows: guards (unexpected CHECK names, a second
 *        source CHECK, a missing key CHECK, an extra CHECK touching source, a mutated postcondition, a second kind CHECK: each RAISEs, rolled
 *        back); M5 forward: every pre-existing row equal, constraint set as specified; the `--|` inverse refuses while an object row exists, then
 *        restores the pre-M5 fingerprint and constraint definitions; M5 again after its inverse.
 *  MAIN  scratch B, `prisma migrate deploy` + bootstrap: (1) the API e2e files in-process (object spot, credits), (2)
 *        test/catalog-object.db-check.ts (the importer through its CLI with a frozen fixture set), (3) API 3101 HTTP checks (asserts its
 *        database is the scratch one), (4) Playwright web 5274 → API 3101, desktop and mobile, when e2e/object-spot-cv216.spec.ts exists.
 * CV216C_REAL_SCRATCH=<abs dir> runs MAIN against the REAL committed set (objects read from <dir>/objects, never written).
 * CV216C_PHASES=M5,MAIN (default both); CV216C_SKIP_PLAYWRIGHT=1 skips (4); CV216C_SKIP_API=1 runs only the DB-check of MAIN. Evidence goes to a
 * private 0700 directory.
 */
const { createRequire } = require('node:module');
const { join, resolve } = require('node:path');
const { existsSync, mkdirSync, writeFileSync, readFileSync, readdirSync } = require('node:fs');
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
  path: [join(repo, '.env'), process.env.CV216C_ENV_FILE ?? ''].filter(Boolean),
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
const M5 = '20261103120000_catalog_object_provenance';
const phases = new Set((input.CV216C_PHASES || 'M5,MAIN').split(','));
const out = join(tmpdir(), `cv216c-${randomBytes(6).toString('hex')}`);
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
  migrationSql(M5)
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
      "SELECT conrelid::regclass::text AS t, conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid::regclass::text IN ('catalog_source_products','catalog_import_batches','catalog_source_families') ORDER BY 1,2",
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
  throw new Error(`${label}: M5 did not raise`);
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
  JWT_ACCESS_SECRET: input.JWT_ACCESS_SECRET || 'cv216c-access-secret-not-real',
  JWT_REFRESH_SECRET: input.JWT_REFRESH_SECRET || 'cv216c-refresh-secret-not-real',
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
  ADMIN_PASSWORD: 'cv216c-admin-not-used',
  BLENDER_MODE: 'off',
  WORKER_CONCURRENCY: '1',
  WORKER_TMP_DIR: './tmp',
});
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

/* ------------------------------------------------------------------------------------------------ M5 */

async function phaseM5(admin) {
  const name = scratchName();
  await admin.query(`CREATE DATABASE "${name}"`);
  evidence.scratch.push(name);
  const c = await connect(name);
  try {
    const dirs = migrationDirs();
    const before = dirs.slice(0, dirs.indexOf(M5));
    // M5 is replayed on a copy built up to the migration before it; later migrations are not applied here.
    must(dirs.includes(M5) && before.length > 0, `M5 ${M5} missing from the migration directory`);
    for (const d of before) await c.query(migrationSql(d));
    // Fixtures of every importer kind, the surface one included (rows M5 must leave untouched).
    await c.query(`
      INSERT INTO plan_definitions (id, audience, code, name) VALUES ('p1','VENDOR','vendor_free','Vendor free');
      INSERT INTO users (id,email,password_hash,role,name,email_verified,updated_at) VALUES ('u1','renoda-studyo@renoda.invalid','x','VENDOR_USER','Renoda Stüdyo',true,now());
      INSERT INTO vendor_profiles (id,user_id,company_name,slug,tax_id,plan_id,status,updated_at) VALUES ('v1','u1','Renoda Stüdyo','renoda-studyo','import-v1','p1','APPROVED',now());
      INSERT INTO catalog_import_batches (id,kind,status,profile,tool_commit,plan_sha256,upload_plan_sha256,manifests_sha256,registry_sha256,report_sha256,selection_sha256,counts)
        VALUES ('b-seed','SEED','APPLIED','e2e','abc1234',repeat('a',64),repeat('a',64),repeat('a',64),repeat('a',64),repeat('a',64),repeat('a',64),'{}'),
               ('b-bulk','BULK_ABO','APPLIED','e2e','abc1234',repeat('b',64),repeat('b',64),repeat('b',64),repeat('b',64),repeat('b',64),repeat('b',64),'{"canary":true}'),
               ('b-att','FAMILY_ATTACH','APPLIED','e2e','abc1234',repeat('c',64),repeat('c',64),repeat('c',64),repeat('c',64),repeat('c',64),repeat('c',64),'{}'),
               ('b-surf','BULK_SURFACE','APPLIED','scratch','abc1234',repeat('d',64),repeat('d',64),repeat('d',64),repeat('d',64),repeat('d',64),repeat('d',64),'{"canary":true}');
      INSERT INTO catalog_import_vendors (id,batch_id,slug,user_id,vendor_profile_id) VALUES ('iv1','b-seed','renoda-studyo','u1','v1');
      INSERT INTO products (id,vendor_id,category_id,name,slug,price,width,depth,height,status,updated_at)
        SELECT 'p-seed','v1',id,'Seed sofa','seed-sofa',100,1,1,1,'ACTIVE',now() FROM categories WHERE slug='kanepe';
      INSERT INTO products (id,vendor_id,category_id,name,slug,price,width,depth,height,status,updated_at)
        SELECT 'p-bulk','v1',id,'Bulk chair','bulk-chair',50,1,1,1,'ACTIVE',now() FROM categories WHERE slug='sandalye';
      INSERT INTO products (id,vendor_id,category_id,name,slug,price,width,depth,height,status,updated_at)
        SELECT 'p-surf','v1',id,'Surface stand-in','surface-stand-in',50,1,1,1,'ACTIVE',now() FROM categories WHERE slug='sandalye';
      INSERT INTO assets_3d (id,product_id,tier,source_format,updated_at) VALUES ('a-seed','p-seed','TIER1_TEAM','GLB',now()),('a-bulk','p-bulk','TIER1_TEAM','GLB',now());
      INSERT INTO catalog_source_products (id,batch_id,source,product_key,family_original_key,product_id,record_sha256)
        VALUES ('sp-seed','b-seed','renoda-fixture','renoda-fixture:family:' || repeat('1',32),NULL,'p-seed',NULL),
               ('sp-bulk','b-bulk','abo','abo:family:' || repeat('2',32),'orig','p-bulk',NULL),
               ('sp-surf','b-surf','renoda-paint','renoda-paint:kar-beyazi',NULL,'p-surf',repeat('e',64));
      INSERT INTO catalog_source_models (id,batch_id,source_product_id,product_id,model_key,asset_id,category_slug,mount,record_sha256,licence,attribution,licence_id,licence_url,author,changes,scale_evidence,derivation)
        VALUES ('m-seed','b-seed','sp-seed','p-seed','renoda-fixture:model:s','a-seed','kanepe','floor',repeat('d',64),'{}','a','CC0-1.0','https://x','a','none','fixture','{}'),
               ('m-bulk','b-bulk','sp-bulk','p-bulk','abo:model:b','a-bulk','sandalye','floor',repeat('e',64),'{}','a','CC-BY-4.0','https://x','a','none','fixture','{}');
      INSERT INTO product_families (id,vendor_id) VALUES ('f1','v1');
      INSERT INTO product_family_members (product_id,family_id,label,axis,is_default,sort_order) VALUES ('p-bulk','f1','A','COLOUR',true,0);
      INSERT INTO catalog_source_families (id,batch_id,source,product_key,family_id,anchor_product_id) VALUES ('sf1','b-att','abo','abo:family:' || repeat('2',32),'f1','p-bulk');
    `);
    const m5 = migrationSql(M5);
    const guards = {};
    guards.unexpectedName = await expectRaise(
      c,
      'renamed key CHECK',
      [
        'ALTER TABLE catalog_source_products RENAME CONSTRAINT catalog_source_products_key_check TO custom_key_check',
        m5,
      ],
      /unexpected CHECK names/,
    );
    guards.secondSourceCheck = await expectRaise(
      c,
      'second source CHECK',
      ["ALTER TABLE catalog_source_products ADD CONSTRAINT extra_source CHECK (source <> '')", m5],
      /expected exactly one CHECK/,
    );
    guards.missingKeyCheck = await expectRaise(
      c,
      'key CHECK missing',
      ['ALTER TABLE catalog_source_products DROP CONSTRAINT catalog_source_products_key_check', m5],
      /expected exactly one CHECK/,
    );
    guards.extraTouching = await expectRaise(
      c,
      'extra CHECK touching source',
      [
        'ALTER TABLE catalog_source_products ADD CONSTRAINT extra_mixed CHECK (source <> family_original_key)',
        m5,
      ],
      /unexpected CHECK touches source/,
    );
    guards.mutatedPostcondition = await expectRaise(
      c,
      'postcondition (mutated M5: key CHECK under another name)',
      [
        m5.replace(
          'ADD CONSTRAINT catalog_source_products_key_check',
          'ADD CONSTRAINT catalog_source_products_key_check2',
        ),
      ],
      /postcondition failed/,
    );
    guards.renamedKindCheck = await expectRaise(
      c,
      'kind CHECK under another name',
      [
        'ALTER TABLE catalog_import_batches RENAME CONSTRAINT catalog_import_batches_kind_check TO custom_kind_check',
        m5,
      ],
      /expected exactly one kind CHECK/,
    );
    guards.familyCheckRenamed = await expectRaise(
      c,
      'family source CHECK under another name',
      [
        'ALTER TABLE catalog_source_families RENAME CONSTRAINT catalog_source_families_source_check TO custom_family_check',
        m5,
      ],
      /catalog_source_families: expected exactly/,
    );
    guards.inverseFamilyPostcondition = await expectRaise(
      c,
      'inverse postcondition (mutated inverse: family source CHECK keeps renoda-blender)',
      [
        m5,
        inverseSql().replace(
          "catalog_source_families_source_check CHECK (source IN ('abo'));",
          "catalog_source_families_source_check CHECK (source IN ('abo','renoda-blender'));",
        ),
      ],
      /M5 inverse postcondition failed/,
    );
    guards.inversePostcondition = await expectRaise(
      c,
      'inverse postcondition (mutated inverse: source CHECK keeps renoda-blender)',
      [
        m5,
        inverseSql().replace(
          "CHECK (source IN ('abo','renoda-fixture','renoda-sam3d','renoda-paint','ambientcg','polyhaven'));",
          "CHECK (source IN ('abo','renoda-fixture','renoda-sam3d','renoda-paint','ambientcg','polyhaven','renoda-blender'));",
        ),
      ],
      /M5 inverse postcondition failed/,
    );
    guards.mutatedKindAssertion = await expectRaise(
      c,
      'kind assertion (mutated M5: a second kind CHECK)',
      [
        m5.replace(
          "SET LOCAL lock_timeout = '10s';",
          "SET LOCAL lock_timeout = '10s'; ALTER TABLE catalog_import_batches ADD CONSTRAINT kind_extra CHECK (kind <> '');",
        ),
      ],
      /exactly one kind CHECK/,
    );
    const fp0 = await tableFingerprints(c);
    const defs0 = await constraintDefs(c);
    await c.query(`BEGIN; ${m5} COMMIT;`);
    const fp1 = await tableFingerprints(c);
    const defs1 = await constraintDefs(c);
    const changed = Object.keys(fp0).filter(
      (t) => JSON.stringify(fp0[t]) !== JSON.stringify(fp1[t]),
    );
    const added = Object.keys(fp1).filter((t) => !fp0[t]);
    must(changed.length === 0, `M5 changed pre-existing rows of ${changed.join(', ')}`);
    must(added.length === 0, `M5 added tables ${added}`);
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
      `CHECKs after M5: ${cspDefs}`,
    );
    const changedDefs = defs1.filter(
      (d) =>
        JSON.stringify(defs0.find((x) => x.t === d.t && x.conname === d.conname)) !==
        JSON.stringify(d),
    );
    must(
      JSON.stringify(changedDefs.map((d) => d.conname).sort()) ===
        JSON.stringify([
          'catalog_import_batches_kind_check',
          'catalog_source_families_source_check',
          'catalog_source_products_key_check',
          'catalog_source_products_source_check',
        ]),
      `M5 changed constraints ${changedDefs.map((d) => d.conname)}`,
    );
    // The new rows are accepted now: an object batch and a renoda-blender key; the inverse refuses while they exist.
    const objectRows = [
      "INSERT INTO catalog_import_batches (id,kind,status,profile,tool_commit,plan_sha256,upload_plan_sha256,manifests_sha256,registry_sha256,report_sha256,selection_sha256,counts) VALUES ('b-obj','BULK_OBJECT','APPLIED','scratch','abc1234',repeat('f',64),repeat('f',64),repeat('f',64),repeat('f',64),repeat('f',64),repeat('f',64),'{}')",
      "INSERT INTO products (id,vendor_id,category_id,name,slug,price,width,depth,height,status,updated_at) SELECT 'p-obj','v1',id,'Spot','spot-x',100,0.1,0.1,0.035,'ACTIVE',now() FROM categories WHERE slug='spot'",
      "INSERT INTO catalog_source_products (id,batch_id,source,product_key,product_id,record_sha256) VALUES ('sp-obj','b-obj','renoda-blender','renoda-blender:spot-slim-100','p-obj',repeat('a',64))",
    ];
    // Rev 5: a renoda-blender size family is accepted now and also stops the inverse.
    const familyRows = [
      "INSERT INTO product_families (id,vendor_id) VALUES ('f-obj','v1')",
      "INSERT INTO catalog_source_families (id,batch_id,source,product_key,family_id,anchor_product_id) VALUES ('sf-obj','b-obj','renoda-blender','renoda-blender:spot-slim-100','f-obj','p-obj')",
    ];
    const refusalFamily = await expectRaise(
      c,
      'inverse with an object family row',
      [...objectRows, ...familyRows, inverseSql()],
      /object rows exist/,
    );
    const refusal = await expectRaise(
      c,
      'inverse with an object row',
      [...objectRows, inverseSql()],
      /object rows exist/,
    );
    const refusalBatchOnly = await expectRaise(
      c,
      'inverse with an object batch only',
      [objectRows[0], inverseSql()],
      /object rows exist/,
    );
    await c.query('CREATE TABLE IF NOT EXISTS _prisma_migrations (migration_name text NOT NULL)');
    await c.query('INSERT INTO _prisma_migrations (migration_name) VALUES ($1)', [M5]);
    await c.query(`BEGIN; ${inverseSql()} COMMIT;`);
    must(
      (
        await c.query(
          'SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = $1',
          [M5],
        )
      ).rows[0].n === 0,
      'the inverse left M5 in _prisma_migrations',
    );
    must(
      JSON.stringify(await tableFingerprints(c)) === JSON.stringify(fp0),
      'the inverse did not restore the pre-M5 rows',
    );
    must(
      JSON.stringify(await constraintDefs(c)) === JSON.stringify(defs0),
      'the inverse did not restore the pre-M5 constraints',
    );
    // Pre-M5 again: a renoda-blender family row is refused by the restored ('abo') CHECK.
    const familyBeforeM5 = await expectRaise(
      c,
      'renoda-blender family before M5',
      [
        "INSERT INTO product_families (id,vendor_id) VALUES ('f-x','v1')",
        "INSERT INTO catalog_source_families (id,batch_id,source,product_key,family_id,anchor_product_id) VALUES ('sf-x','b-att','renoda-blender','renoda-blender:x','f-x','p-bulk')",
      ],
      /catalog_source_families_source_check/,
    );
    await c.query(`BEGIN; ${m5} COMMIT;`);
    must(
      JSON.stringify(await constraintDefs(c)) === JSON.stringify(defs1),
      'M5 after its inverse differs',
    );
    // After a rollback of the object rows the inverse succeeds (the operator path on a rehearsal copy).
    await c.query(`BEGIN; ${objectRows.join(';')}; COMMIT;`);
    await c.query(
      "BEGIN; DELETE FROM catalog_source_products WHERE id='sp-obj'; DELETE FROM products WHERE id='p-obj'; DELETE FROM catalog_import_batches WHERE id='b-obj'; COMMIT;",
    );
    await c.query(`BEGIN; ${inverseSql()} COMMIT;`);
    must(
      JSON.stringify(await constraintDefs(c)) === JSON.stringify(defs0),
      'inverse after rollback',
    );
    evidence.m5 = {
      database: name,
      migrationsBeforeM5: before.length,
      tables: Object.keys(fp0).length,
      preExistingRows: Object.fromEntries(
        Object.entries(fp0)
          .filter(([, v]) => v.n)
          .map(([k, v]) => [k, v.n]),
      ),
      changedTables: changed,
      constraintsAfter: defs1.filter(
        (d) =>
          d.t === 'catalog_source_products' || d.conname === 'catalog_import_batches_kind_check',
      ),
      guards,
      inverseRefusals: [refusal, refusalBatchOnly, refusalFamily],
      familyRefusedWithoutM5: familyBeforeM5,
      inverseRestores: true,
    };
    log(
      `PASS M5: ${before.length} migrations SQL-built, ${Object.keys(fp0).length} tables, rows unchanged, 10 guards raise, inverse refuses with object rows, restores, succeeds after rollback`,
    );
  } finally {
    await c.end();
  }
}

/* ------------------------------------------------------------------------------------------------ MAIN */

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
  log(`PASS MAIN setup: ${name} migrated (head incl. M5) and bootstrapped`);

  const skipApi = input.CV216C_SKIP_API === '1';
  if (!skipApi) {
    const e2e = run(
      'pnpm',
      [
        'exec',
        'vitest',
        'run',
        '--config',
        'vitest.e2e.config.ts',
        'test/catalog-object-spot.e2e.ts',
        'test/catalog-credits.e2e.ts',
        'test/catalog-surface-paint.e2e.ts',
      ],
      { cwd: apiRoot, env: apiEnv(name) },
    );
    writeFileSync(join(out, 'api-e2e.log'), e2e.output, { mode: 0o600 });
    evidence.apiE2e = (e2e.output.match(/Tests\s+.*$/m) || [''])[0].trim();
    must(e2e.status === 0, `API e2e failed (${evidence.apiE2e}); see ${out}/api-e2e.log`);
    log(`PASS MAIN (1) API e2e in-process: ${evidence.apiE2e}`);
  } else log('SKIP MAIN (1) API e2e (CV216C_SKIP_API=1)');

  const check = run(
    'pnpm',
    ['exec', 'vitest', 'run', '--config', 'vitest.catalog-object.config.ts'],
    {
      cwd: workerRoot,
      env: {
        ...baseEnv(),
        NODE_ENV: 'test',
        CV216C_DB_REVIEWED: '1',
        CV216C_SCRATCH_URL: scratchUrl,
        CV216C_OBJECTS_OUT: join(out, 'objects'),
        // CV216C_REAL_SCRATCH=<the Mac scratch dir freeze wrote>: the DB-check imports the REAL committed set (its 36 objects copied
        // from there, read-only); without it, a fixture set frozen into a temporary repository copy.
        ...(input.CV216C_REAL_SCRATCH ? { CV216C_REAL_SCRATCH: input.CV216C_REAL_SCRATCH } : {}),
        CV216C_S3_ENDPOINT: input.S3_ENDPOINT || 'http://localhost:9000',
        CV216C_S3_ACCESS_KEY_ID: input.S3_ACCESS_KEY_ID || '',
        CV216C_S3_SECRET_ACCESS_KEY: input.S3_SECRET_ACCESS_KEY || '',
      },
    },
  );
  writeFileSync(join(out, 'db-check.log'), check.output, { mode: 0o600 });
  evidence.dbCheck = (check.output.match(/Tests\s+.*$/m) || [''])[0].trim();
  evidence.dbCheckEvidence = (check.output.match(/CV216C evidence (.*)$/m) || [])[1];
  must(check.status === 0, `DB-check failed (${evidence.dbCheck}); see ${out}/db-check.log`);
  log(
    `PASS MAIN (2) importer DB-check (${input.CV216C_REAL_SCRATCH ? 'REAL committed set' : 'fixture set'}): ${evidence.dbCheck}`,
  );

  if (skipApi) {
    log('SKIP MAIN (3)/(4) API and Playwright (CV216C_SKIP_API=1)');
    return;
  }
  // (3) API on 3101 against the scratch database (needs `pnpm --filter @keyif/api build`).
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
    const spots = await getJson('/api/v1/products?category=spot&pageSize=50');
    // Rev 4/5: two cards (each family collapsed to its default member), each with a SIZE family read of 5 / 4 members.
    const ours = spots.body.items.filter((p) => /LED Spot Ø\d+$/.test(p.name));
    must(
      ours.length === 2 &&
        ours.some((p) => p.name === 'Sıva Üstü İnce LED Spot Ø100' && p.price === 250) &&
        ours.some((p) => p.name === 'Sıva Üstü Silindir LED Spot Ø90' && p.price === 200),
      `spot cards ${JSON.stringify(ours.map((p) => [p.name, p.price]))}`,
    );
    const families = {};
    for (const card of ours) {
      const fam = await getJson(`/api/v1/products/${card.id}/family`);
      must(fam.body && fam.body.axis === 'SIZE', `family read of ${card.name}`);
      families[card.name] = fam.body.members.map((m) => [m.label, m.price, m.width, m.height]);
    }
    must(
      JSON.stringify(families['Sıva Üstü İnce LED Spot Ø100']) ===
        JSON.stringify([
          ['Ø80 mm', 200, 0.08, 0.03],
          ['Ø100 mm', 250, 0.1, 0.035],
          ['Ø120 mm', 350, 0.12, 0.035],
          ['Ø150 mm', 550, 0.15, 0.04],
          ['Ø200 mm', 800, 0.2, 0.045],
        ]) &&
        JSON.stringify(families['Sıva Üstü Silindir LED Spot Ø90']) ===
          JSON.stringify([
            ['Ø60 mm', 100, 0.06, 0.08],
            ['Ø75 mm', 150, 0.075, 0.09],
            ['Ø90 mm', 200, 0.09, 0.1],
            ['Ø110 mm', 300, 0.11, 0.12],
          ]),
      `family members ${JSON.stringify(families)}`,
    );
    must(
      ours.every((p) => p.kind === 'OBJECT' && p.priceIndicative === true && p.priceUnit === null),
      'list: OBJECT + priceIndicative',
    );
    const slim = ours.find((p) => p.name.endsWith('Ø100'));
    const detail = await getJson(`/api/v1/products/${slim.slug}`);
    must(
      detail.body.anchorType === 'CEILING' &&
        detail.body.fixtureType === 'SPOT' &&
        /catalog\/objects\/renoda-blender\/spot-slim-100\//.test(
          detail.body.currentValidatedAsset.glbUrl,
        ) &&
        /catalog\/objects\/renoda-blender\/spot-slim-100\//.test(
          detail.body.currentValidatedAsset.mobileGlbUrl,
        ),
      'detail: CEILING SPOT with both asset URLs',
    );
    const asset = await fetch(
      detail.body.currentValidatedAsset.glbUrl.replace('localhost', '127.0.0.1'),
    ).then(
      (r) => r.status,
      () => 0,
    );
    const credits = await getJson('/api/v1/credits');
    must(!JSON.stringify(credits.body).includes('renoda-blender'), 'renoda-blender credited');
    must(
      credits.body.groups.every((g) =>
        ['abo', 'renoda-fixture', 'renoda-sam3d'].includes(g.source),
      ),
      'groups changed',
    );
    const pc = await getJson(`/api/v1/products/${slim.slug}/credits`);
    must(pc.body.models.length === 0 && pc.body.textures.length === 0, 'product credits');
    evidence.http = {
      spots: ours.map((p) => [p.name, p.price, p.priceIndicative]),
      families,
      detail: {
        slug: slim.slug,
        anchorType: detail.body.anchorType,
        fixtureType: detail.body.fixtureType,
      },
      publicGlbStatus: asset,
      creditGroups: credits.body.groups.map((g) => [g.source, g.productCount]),
      creditsTotal: credits.body.total,
    };
    // Member slugs (Ø150, Ø80) for the Playwright pick-and-swap, straight from the scratch database.
    const slimSlugs = Object.fromEntries(
      (
        await db.query(
          "SELECT m.label,p.slug FROM product_family_members m JOIN products p ON p.id=m.product_id JOIN catalog_source_families f ON f.family_id=m.family_id WHERE f.product_key='renoda-blender:spot-slim-100'",
        )
      ).rows.map((r) => [r.label, r.slug]),
    );
    must(slimSlugs['Ø150 mm'] && slimSlugs['Ø80 mm'], 'slim member slugs');
    log(`PASS MAIN (3) API 3101: ${JSON.stringify(evidence.http).slice(0, 400)}`);

    if (
      input.CV216C_SKIP_PLAYWRIGHT === '1' ||
      !existsSync(join(webRoot, 'e2e/object-spot-cv216.spec.ts'))
    ) {
      log(
        'SKIP MAIN (4) Playwright (CV216C_SKIP_PLAYWRIGHT=1 or no e2e/object-spot-cv216.spec.ts)',
      );
      return;
    }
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
    const pw = run(
      'pnpm',
      ['exec', 'playwright', 'test', 'e2e/object-spot-cv216.spec.ts', '--reporter', 'line'],
      {
        cwd: webRoot,
        env: {
          ...baseEnv(),
          E2E_BASE_URL: `http://localhost:${WEB_PORT}`,
          CV216C_STATE_DIR: out,
          CV216C_OBJECTS_DIR: join(out, 'objects'),
          CV216C_SPOT_SLUGS: ours.map((p) => p.slug).join(','),
          CV216C_SLIM_SLUGS: JSON.stringify(slimSlugs),
        },
      },
    );
    writeFileSync(join(out, 'playwright.log'), pw.output, { mode: 0o600 });
    // Per-step durations written by the spec; a step above 120 s is flagged for investigation (spec header).
    const durations = readdirSync(out)
      .filter((f) => /^durations-.*\.json$/.test(f))
      .map((f) => JSON.parse(readFileSync(join(out, f), 'utf8')));
    const slowSteps = durations.flatMap((d) =>
      d.steps
        .filter((x) => x.ms > 120_000)
        .map((x) => `${d.project}/${d.test}/${x.step} ${x.ms} ms`),
    );
    evidence.playwright = {
      result: (pw.output.match(/\d+ passed.*$/m) || [''])[0],
      screenshots: readdirSync(out).filter((f) => f.endsWith('.png')),
      durations,
      slowSteps,
    };
    if (slowSteps.length)
      log(`WARN Playwright steps above 120 s (investigate): ${slowSteps.join('; ')}`);
    must(pw.status === 0, `Playwright failed; see ${out}/playwright.log`);
    log(
      `PASS MAIN (4) Playwright: ${evidence.playwright.result}; max step ${Math.max(0, ...durations.flatMap((d) => d.steps.map((x) => x.ms)))} ms`,
    );
  } finally {
    await db.end();
  }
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
    if (phases.has('M5')) await phaseM5(admin);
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
