#!/usr/bin/env node
/**
 * Reviewed runner for CV2-05v-6a (migration 20261030090000_catalog_family_provenance: test/catalog-family-provenance.db-check.ts plus
 * the DDL proofs that need a scratch database: backfill on seed-shaped provenance, the guards, the single-CHECK assertion and the
 * operator reset).
 *
 *   pnpm --filter @keyif/api test:catalog-family-provenance:reviewed
 *
 * Targets: keyif_catalog_e2e and ONE fresh scratch database created (and dropped) by this process. It forces the e2e URL
 * (local host, port 5432, schema public) whatever DATABASE_URL says, never touches keyif_catalog / keyif_mobile* / keyif_editor,
 * never resets or seeds, runs no HTTP server / Redis / storage client, and observes (never owns) the dev API 3100 / web 5273
 * listeners.
 *
 * Phases
 *  1. e2e preflight (read-only): every migration except this one (and any later) has exactly one successful row with the file
 *     checksum; this one is pending or already applied with its file checksum.
 *  2. scratch: create DB, apply the migrations before this one as raw SQL, copy every public table of e2e that exists there (superuser
 *     session_replication_role=replica), insert SEED-SHAPED provenance (SEED_FIXTURE products, each with asset, source product, one
 *     model, two images: the live shape), fingerprint every table, apply the migration, and prove
 *       - every table except the provenance ones is byte-identical, the provenance tables are identical apart from the new column,
 *       - every model got the product of its asset, which is also its source product's product (the backfill),
 *       - the db-check passes on it;
 *     then negative migrations (nothing is applied by a failed one): a renamed kind CHECK (the assertion fires), a model whose asset
 *     belongs to another product than its source product (the backfill guard fires); then the operator reset: it refuses while a
 *     family row or a sibling model exists, and otherwise restores the schema snapshot and fingerprints exactly; re-apply equals
 *     the first apply.
 *  3. e2e: fingerprint (provenance tables the migration changes excluded), `prisma migrate deploy` ONLY if pending (no reset, no
 *     generate), fingerprint again (existing tables equal), run the db-check against e2e.
 * Evidence goes to a private 0700 directory.
 */
const { randomUUID, randomBytes, createHash } = require('node:crypto');
const { spawn, spawnSync, execFileSync } = require('node:child_process');
const { mkdirSync, openSync, closeSync, writeFileSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { createRequire } = require('node:module');
const { resolve, join } = require('node:path');
const { migrationHistoryProblems, readMigrationDirectories, HISTORY_SQL } = require('./migration-history.cjs');

const MIGRATION = '20261030090000_catalog_family_provenance';
const NEW_TABLES = ['catalog_source_families'];
const SEED_FIXTURE = 267;
const apiRoot = resolve(__dirname, '..');
const repoRoot = resolve(apiRoot, '../..');
const req = createRequire(join(apiRoot, 'package.json'));
const { Client } = req('pg');
const migrationRoot = join(apiRoot, 'prisma/migrations');

const input = { ...process.env };
req('dotenv').config({ path: [join(apiRoot, '.env'), join(repoRoot, '.env')], processEnv: input, quiet: true });
const base = new URL(input.DATABASE_URL || 'x:');
const local = (u) => ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
if (!['postgres:', 'postgresql:'].includes(base.protocol) || !local(base) || (base.port || '5432') !== '5432'
  || !['/keyif_catalog', '/keyif_catalog_e2e'].includes(base.pathname) || base.hash
  || [...base.searchParams].some(([k, v]) => k !== 'schema' || v !== 'public')) {
  throw new Error('Catalogue local database required');
}
const urlFor = (name) => { const u = new URL(base.href); u.pathname = `/${name}`; u.search = ''; u.port = '5432'; return u.href; };
const e2eUrl = urlFor('keyif_catalog_e2e');
const scratchName = `cv2_05v6a_${randomBytes(16).toString('hex')}`;
const scratchUrl = urlFor(scratchName);

const sql = (name) => readFileSync(join(migrationRoot, name, 'migration.sql'), 'utf8');
const digest = (text) => createHash('sha256').update(text).digest('hex');
const allMigrations = readMigrationDirectories(migrationRoot).map((d) => d.name).sort();
if (!allMigrations.includes(MIGRATION)) throw new Error('Migration directory missing');
// Only the migrations before this one build the scratch database; later ones (if any) are neither applied to it nor a problem here.
const prior = allMigrations.filter((m) => m < MIGRATION);
const later = allMigrations.filter((m) => m > MIGRATION);
const migrationSql = sql(MIGRATION);

// Operator reset (transactional, refuses to destroy family data, keeps _prisma_migrations consistent). Run only before any
// FAMILY_ATTACH data exists; after attaches the batch rollback (9.6) comes first. The three-kind CHECK is restored only when no
// BULK_ABO batch exists (05f3 may have written one); with one the CHECK is left as the migration made it.
const OPERATOR_RESET_SQL = `
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$ BEGIN
  IF to_regclass('public.catalog_source_families') IS NULL THEN
    RAISE EXCEPTION 'catalog_source_families is missing; nothing to roll back';
  END IF;
  IF EXISTS (SELECT 1 FROM catalog_source_families) THEN
    RAISE EXCEPTION 'family provenance exists; use the 05v-6 batch rollback first';
  END IF;
  IF EXISTS (SELECT 1 FROM catalog_source_models m JOIN catalog_source_products p ON p.id = m.source_product_id WHERE p.product_id <> m.product_id) THEN
    RAISE EXCEPTION 'sibling models exist; use the 05v-6 batch rollback first';
  END IF;
  IF EXISTS (SELECT 1 FROM catalog_import_batches WHERE kind = 'FAMILY_ATTACH') THEN
    RAISE EXCEPTION 'a FAMILY_ATTACH batch exists; use the 05v-6 batch rollback first';
  END IF;
END $$;
DROP TABLE "catalog_source_families";
DROP INDEX "catalog_source_products_key_product_idx";
DROP INDEX "catalog_source_models_source_product_idx";
ALTER TABLE "catalog_source_models" DROP CONSTRAINT "catalog_source_models_product_id_fkey";
ALTER TABLE "catalog_source_models" DROP CONSTRAINT "catalog_source_models_product_id_key";
ALTER TABLE "catalog_source_models" DROP COLUMN "product_id";
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM catalog_import_batches WHERE kind = 'BULK_ABO') THEN
    ALTER TABLE catalog_import_batches DROP CONSTRAINT catalog_import_batches_kind_check;
    ALTER TABLE catalog_import_batches ADD CONSTRAINT catalog_import_batches_kind_check CHECK (kind IN ('SEED','DEACTIVATE','REACTIVATE'));
  END IF;
END $$;
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261030090000_catalog_family_provenance';
COMMIT;
`;

function listeners(port) {
  try {
    return execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fp'], { encoding: 'utf8' })
      .split('\n').filter((l) => l.startsWith('p')).map((l) => Number(l.slice(1))).sort((a, b) => a - b);
  } catch (error) {
    if (error.status === 1) return [];
    throw error;
  }
}

/** md5 of every public table (except `skip`) as ordered jsonb text; `drop` removes columns first (the new one). Only hashes leave PostgreSQL. */
async function fingerprint(db, { skip = [], drop = {} } = {}) {
  const tables = (await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows.map((r) => r.tablename)
    .filter((t) => t !== '_prisma_migrations' && !skip.includes(t));
  const out = {};
  for (const t of tables) {
    if (!/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(t)) throw new Error('Unsafe table name');
    const minus = (drop[t] ?? []).map((c) => ` - '${c}'`).join('');
    const row = (await db.query(`SELECT count(*)::int AS n, md5(coalesce(jsonb_agg((to_jsonb(x)${minus}) ORDER BY (to_jsonb(x)${minus})::text)::text,'[]')) AS hash FROM "${t}" x`)).rows[0];
    out[t] = `${row.n}:${row.hash}`;
  }
  return out;
}

/** Full structural snapshot of the public schema (tables, columns, indexes, constraints, triggers, functions, enums). */
async function snapshot(db) {
  const q = async (s) => (await db.query(s)).rows.map((r) => Object.values(r).join('|'));
  const parts = {
    tables: await q("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY 1"),
    columns: await q("SELECT table_name, column_name, data_type, udt_name, is_nullable, coalesce(column_default,'') FROM information_schema.columns WHERE table_schema='public' ORDER BY 1, ordinal_position"),
    indexes: await q("SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname='public' ORDER BY 1, 2"),
    constraints: await q("SELECT conrelid::regclass::text, conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace='public'::regnamespace ORDER BY 1, 2"),
    triggers: await q("SELECT tgrelid::regclass::text, tgname, tgenabled, pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal ORDER BY 1, 2"),
    functions: await q("SELECT p.proname, pg_get_function_identity_arguments(p.oid), md5(p.prosrc) FROM pg_proc p WHERE p.pronamespace='public'::regnamespace ORDER BY 1, 2"),
    enums: await q("SELECT t.typname, e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typnamespace='public'::regnamespace ORDER BY t.typname, e.enumsortorder"),
    types: await q("SELECT typname, typtype FROM pg_type WHERE typnamespace='public'::regnamespace AND typtype IN ('e','c','d') AND typname !~ '^_' ORDER BY 1"),
  };
  return { parts, hash: digest(JSON.stringify(parts)) };
}
const only = (a, b) => ({ added: b.filter((x) => !a.includes(x)), removed: a.filter((x) => !b.includes(x)) });
function snapshotDiff(a, b) {
  const out = {};
  for (const k of Object.keys(a.parts)) {
    const d = only(a.parts[k], b.parts[k]);
    if (d.added.length || d.removed.length) out[k] = d;
  }
  return out;
}

async function copyData(from, to) {
  // Only tables the scratch database has (it is built from the migrations before this one; e2e may carry later tables too).
  const scratchTables = new Set((await to.query("SELECT tablename FROM pg_tables WHERE schemaname='public'")).rows.map((r) => r.tablename));
  const tables = (await from.query("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename <> '_prisma_migrations' ORDER BY tablename")).rows.map((r) => r.tablename)
    .filter((t) => scratchTables.has(t));
  await to.query("SET session_replication_role = 'replica'"); // superuser: FK/trigger-free bulk copy into the scratch DB only
  await to.query(`TRUNCATE ${tables.map((t) => `"${t}"`).join(', ')}`);
  const copied = {};
  for (const t of tables) {
    if (!/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(t)) throw new Error('Unsafe table name');
    const rows = (await from.query(`SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) AS j FROM "${t}" x`)).rows[0].j;
    if (rows.length) await to.query(`INSERT INTO "${t}" SELECT * FROM jsonb_populate_recordset(NULL::"${t}", $1::jsonb)`, [JSON.stringify(rows)]);
    copied[t] = rows.length;
  }
  await to.query("SET session_replication_role = 'origin'");
  return copied;
}

/**
 * The live shape in miniature (before the migration): one SEED batch, N products each with one asset, one source product, one model
 * and two images. Inserted with the FK/trigger-free session (superuser, scratch only) so the fixture needs no vendor graph; the
 * migration's own FK to products is validated against these product rows.
 */
async function insertSeedShapedProvenance(db, n) {
  await db.query("SET session_replication_role = 'replica'");
  await db.query(`INSERT INTO catalog_import_batches (id, kind, status, profile, tool_commit, plan_sha256, upload_plan_sha256, manifests_sha256, registry_sha256, report_sha256, selection_sha256, counts)
    VALUES ('seedfx-batch', 'SEED', 'APPLIED', 'cv2-05v6a', 'cv2-05v6a', repeat('a',64), repeat('a',64), repeat('a',64), repeat('a',64), repeat('a',64), repeat('a',64), '{}'::jsonb)`);
  await db.query(`INSERT INTO products (id, vendor_id, category_id, name, slug, price, width, depth, height, updated_at)
    SELECT 'seedfx-p-' || i, 'seedfx-vendor', 'seedfx-category', 'seed ' || i, 'seedfx-' || i, 10, 1, 1, 1, now() FROM generate_series(1, $1) i`, [n]);
  await db.query(`INSERT INTO assets_3d (id, product_id, tier, source_format, updated_at)
    SELECT 'seedfx-a-' || i, 'seedfx-p-' || i, 'TIER1_TEAM', 'GENERATED', now() FROM generate_series(1, $1) i`, [n]);
  await db.query(`INSERT INTO catalog_source_products (id, batch_id, source, product_key, product_id)
    SELECT 'seedfx-sp-' || i, 'seedfx-batch', 'abo', 'abo:family:' || md5('seedfx' || i), 'seedfx-p-' || i FROM generate_series(1, $1) i`, [n]);
  await db.query(`INSERT INTO catalog_source_models (id, batch_id, source_product_id, model_key, asset_id, category_slug, mount, record_sha256, licence, attribution, licence_id, licence_url, author, changes, scale_evidence, derivation)
    SELECT 'seedfx-m-' || i, 'seedfx-batch', 'seedfx-sp-' || i, 'abo:model:' || md5('seedfx-m' || i), 'seedfx-a-' || i, 'x', 'floor', repeat('b',64), '{}'::jsonb, 'a', 'CC-BY-4.0', 'https://example.invalid/l', 'a', 'c', 's', '{}'::jsonb
    FROM generate_series(1, $1) i`, [n]);
  await db.query(`INSERT INTO product_images (id, product_id, url, object_key, sort_order)
    SELECT 'seedfx-i-' || i || '-' || k, 'seedfx-p-' || i, 'http://localhost/i', 'k' || i || k, k FROM generate_series(1, $1) i, generate_series(0, 1) k`, [n]);
  await db.query(`INSERT INTO catalog_source_images (id, source_model_id, sha256, role, product_image_id, licence, author, source_url, changes)
    SELECT 'seedfx-si-' || i || '-' || k, 'seedfx-m-' || i, repeat(k::text, 64), 'catalogue_photo', 'seedfx-i-' || i || '-' || k, '{}'::jsonb, 'a', 'u', 'c' FROM generate_series(1, $1) i, generate_series(0, 1) k`, [n]);
  await db.query("SET session_replication_role = 'origin'");
}
async function removeSeedShapedProvenance(db) {
  await db.query("SET session_replication_role = 'replica'");
  await db.query("DELETE FROM catalog_source_images WHERE id LIKE 'seedfx-%'");
  await db.query("DELETE FROM product_images WHERE id LIKE 'seedfx-%'");
  await db.query("DELETE FROM catalog_source_models WHERE id LIKE 'seedfx-%'");
  await db.query("DELETE FROM catalog_source_products WHERE id LIKE 'seedfx-%'");
  await db.query("DELETE FROM assets_3d WHERE id LIKE 'seedfx-%'");
  await db.query("DELETE FROM products WHERE id LIKE 'seedfx-%'");
  await db.query("DELETE FROM catalog_import_batches WHERE id = 'seedfx-batch'");
  await db.query("SET session_replication_role = 'origin'");
}

function vitest(dir, name, env) {
  const fd = openSync(join(dir, `vitest-${name}.log`), 'wx', 0o600);
  const child = spawn('pnpm', ['--filter', '@keyif/api', 'exec', 'vitest', 'run', '--config', 'vitest.catalog-family-provenance.config.ts'], {
    cwd: repoRoot, env: { PATH: input.PATH, HOME: input.HOME, TMPDIR: input.TMPDIR, LANG: input.LANG, FORCE_COLOR: '0', NODE_ENV: 'test', CV2_05V6A_REVIEWED: '1', CV2_05V6A_RUN_DIR: dir, ...env }, stdio: ['ignore', fd, fd],
  });
  closeSync(fd);
  return new Promise((done) => { child.once('error', () => done(1)); child.once('exit', (c) => done(c)); });
}

async function historyCheck(client, allowPending) {
  const rows = (await client.query(HISTORY_SQL)).rows;
  const dirs = readMigrationDirectories(migrationRoot);
  const problems = migrationHistoryProblems(rows, dirs);
  const expected = `pending migration (no successful row): ${MIGRATION}`;
  const laterPending = later.map((m) => `pending migration (no successful row): ${m}`);
  const ignored = (p) => laterPending.includes(p) || (allowPending && p === expected);
  return { problems: problems.filter((p) => !ignored(p)), newMigrationApplied: !problems.includes(expected) };
}

/** Runs `statements` expecting the message; the (simple-protocol, single implicit transaction) multi-statement script must leave no trace. */
async function mustFail(db, statements, pattern, probeColumn) {
  let message = null;
  try { await db.query(statements); } catch (error) { message = error.message; await db.query('ROLLBACK').catch(() => undefined); }
  const column = (await db.query("SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='catalog_source_models' AND column_name=$1", [probeColumn])).rowCount;
  const table = (await db.query("SELECT to_regclass('public.catalog_source_families') AS r")).rows[0].r;
  return { message, refusedAsExpected: !!message && pattern.test(message), nothingApplied: column === 0 && table === null };
}

(async () => {
  const dir = join(tmpdir(), `cv2-05v6a-provenance-${randomUUID()}`);
  mkdirSync(dir, { mode: 0o700 });
  const live = () => ({ api3100: listeners(3100), web5273: listeners(5273) });
  const evidence = { dir, databaseUrlWasRedirectedToE2e: base.pathname !== '/keyif_catalog_e2e', scratch: scratchName, before: live(), scratchDropped: false, migrationSha256: digest(migrationSql), priorMigrations: prior.length, laterMigrationsIgnored: later.length };
  let e2e; let scratch; let created = false; let failure;
  try {
    e2e = new Client({ connectionString: e2eUrl, connectionTimeoutMillis: 5000 });
    await e2e.connect();
    const id = (await e2e.query('SELECT current_database() AS db, current_schema() AS schema, inet_server_port() AS port, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS su')).rows[0];
    if (id.db !== 'keyif_catalog_e2e' || id.schema !== 'public' || id.port !== 5432) throw new Error('Unexpected connected target');
    if (!id.su) throw new Error('Superuser required for the scratch data copy');
    const pre = await historyCheck(e2e, true);
    if (pre.problems.length) throw new Error(`E2E migration history not acceptable: ${pre.problems.join('; ')}`);
    evidence.preflight = { database: id.db, priorMigrationsVerified: prior.length, newMigrationAlreadyApplied: pre.newMigrationApplied };

    // ---- Phase 2: scratch -------------------------------------------------------------------------------------------
    await e2e.query(`CREATE DATABASE "${scratchName}"`);
    created = true;
    scratch = new Client({ connectionString: scratchUrl });
    await scratch.connect();
    for (const m of prior) await scratch.query(sql(m));
    await scratch.query('CREATE TABLE "_prisma_migrations" ("migration_name" text PRIMARY KEY)');
    evidence.scratchCopyRows = await copyData(e2e, scratch).catch((e) => { throw new Error(`scratch data copy failed: ${e.message}`); });
    await insertSeedShapedProvenance(scratch, SEED_FIXTURE);
    const fp0 = await fingerprint(scratch);
    const snap0 = await snapshot(scratch);
    const seedRows = (await scratch.query(`SELECT (SELECT count(*)::int FROM catalog_source_products) sp, (SELECT count(*)::int FROM catalog_source_models) m,
      (SELECT count(*)::int FROM catalog_source_images) i, (SELECT count(*)::int FROM products WHERE id LIKE 'seedfx-%') p`)).rows[0];
    evidence.seedShapedFixture = seedRows;
    if (seedRows.m < SEED_FIXTURE || seedRows.p !== SEED_FIXTURE) throw new Error('Seed-shaped fixture not inserted');

    await scratch.query(migrationSql);
    await scratch.query('INSERT INTO "_prisma_migrations" VALUES ($1)', [MIGRATION]);
    const drop = { catalog_source_models: ['product_id'] };
    const fp1 = await fingerprint(scratch, { skip: NEW_TABLES, drop });
    const snap1 = await snapshot(scratch);
    const equal = JSON.stringify(fp0) === JSON.stringify(fp1);
    const backfill = (await scratch.query(`SELECT count(*)::int AS models,
        count(*) FILTER (WHERE m.product_id = a.product_id)::int AS equals_asset_product,
        count(*) FILTER (WHERE m.product_id = p.product_id)::int AS equals_source_product,
        count(*) FILTER (WHERE m.product_id IS NULL)::int AS nulls
      FROM catalog_source_models m JOIN assets_3d a ON a.id = m.asset_id JOIN catalog_source_products p ON p.id = m.source_product_id`)).rows[0];
    evidence.scratchMigration = { tables: Object.keys(fp0).length, rowsAcrossTables: Object.values(fp0).reduce((a, v) => a + Number(v.split(':')[0]), 0), existingTablesEqual: equal, backfill, schemaDelta: snapshotDiff(snap0, snap1), newTableRows: (await scratch.query('SELECT count(*)::int AS n FROM catalog_source_families')).rows[0].n };
    if (!equal) throw new Error('Scratch migration rewrote existing rows');
    if (backfill.models !== seedRows.m || backfill.equals_asset_product !== backfill.models || backfill.equals_source_product !== backfill.models || backfill.nulls !== 0) throw new Error('Backfill is not exact');
    await scratch.end(); scratch = undefined;

    evidence.scratchDbCheckExit = await vitest(dir, 'scratch', { DATABASE_URL: scratchUrl, CV2_05V6A_TARGET: 'scratch', CV2_05V6A_SCRATCH_DB: scratchName });
    if (evidence.scratchDbCheckExit !== 0) throw new Error('DB-check failed on scratch');

    scratch = new Client({ connectionString: scratchUrl });
    await scratch.connect();
    const fp2 = await fingerprint(scratch, { skip: NEW_TABLES, drop });
    // Guards: a family row, a sibling model and a FAMILY_ATTACH batch each make the operator reset refuse and leave everything in place.
    const guards = {};
    await scratch.query("SET session_replication_role = 'replica'");
    await scratch.query("INSERT INTO product_families (id, vendor_id) VALUES ('guard-family', 'seedfx-vendor')");
    await scratch.query("INSERT INTO catalog_source_families (id, batch_id, source, product_key, family_id, anchor_product_id) SELECT 'guard-sf', 'seedfx-batch', 'abo', product_key, 'guard-family', product_id FROM catalog_source_products WHERE id = 'seedfx-sp-1'");
    await scratch.query("SET session_replication_role = 'origin'");
    const intact = async () => (await scratch.query("SELECT (SELECT count(*)::int FROM catalog_source_families) f, (SELECT count(*)::int FROM _prisma_migrations WHERE migration_name = $1) m, (SELECT count(*)::int FROM information_schema.columns WHERE table_name = 'catalog_source_models' AND column_name = 'product_id') c", [MIGRATION])).rows[0];
    const refuse = async (label, pattern) => {
      let message = null;
      try { await scratch.query(OPERATOR_RESET_SQL); } catch (error) { message = error.message; await scratch.query('ROLLBACK'); }
      const state = await intact();
      guards[label] = { refusedWith: message, intact: state };
      if (!message || !pattern.test(message) || state.m !== 1 || state.c !== 1) throw new Error(`Operator reset guard did not protect ${label}`);
    };
    await refuse('family row', /family provenance exists/);
    await scratch.query("DELETE FROM catalog_source_families WHERE id = 'guard-sf'");
    await scratch.query("DELETE FROM product_families WHERE id = 'guard-family'");
    await scratch.query("SET session_replication_role = 'replica'");
    await scratch.query("INSERT INTO products (id, vendor_id, category_id, name, slug, price, width, depth, height, updated_at) VALUES ('guard-sibling', 'seedfx-vendor', 'seedfx-category', 's', 'guard-sibling', 1, 1, 1, 1, now())");
    await scratch.query("INSERT INTO assets_3d (id, product_id, tier, source_format, updated_at) VALUES ('guard-asset', 'guard-sibling', 'TIER1_TEAM', 'GENERATED', now())");
    await scratch.query(`INSERT INTO catalog_source_models (id, batch_id, source_product_id, product_id, model_key, asset_id, category_slug, mount, record_sha256, licence, attribution, licence_id, licence_url, author, changes, scale_evidence, derivation)
      VALUES ('guard-model', 'seedfx-batch', 'seedfx-sp-1', 'guard-sibling', 'abo:model:guard', 'guard-asset', 'x', 'floor', repeat('b',64), '{}'::jsonb, 'a', 'CC-BY-4.0', 'https://example.invalid/l', 'a', 'c', 's', '{}'::jsonb)`);
    await scratch.query("SET session_replication_role = 'origin'");
    await refuse('sibling model', /sibling models exist/);
    await scratch.query("DELETE FROM catalog_source_models WHERE id = 'guard-model'");
    await scratch.query("SET session_replication_role = 'replica'");
    await scratch.query("DELETE FROM assets_3d WHERE id = 'guard-asset'");
    await scratch.query("DELETE FROM products WHERE id = 'guard-sibling'");
    await scratch.query("INSERT INTO catalog_import_batches (id, kind, status, profile, tool_commit, plan_sha256, upload_plan_sha256, manifests_sha256, registry_sha256, report_sha256, selection_sha256, counts) VALUES ('guard-attach', 'FAMILY_ATTACH', 'APPLIED', 'x', 'x', repeat('a',64), repeat('a',64), repeat('a',64), repeat('a',64), repeat('a',64), repeat('a',64), '{}'::jsonb)");
    await scratch.query("SET session_replication_role = 'origin'");
    await refuse('FAMILY_ATTACH batch', /FAMILY_ATTACH batch exists/);
    await scratch.query("DELETE FROM catalog_import_batches WHERE id = 'guard-attach'");
    evidence.scratchResetGuards = guards;

    await scratch.query(OPERATOR_RESET_SQL);
    const fp3 = await fingerprint(scratch);
    const snap3 = await snapshot(scratch);
    const rowLeft = (await scratch.query('SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE migration_name = $1', [MIGRATION])).rows[0].n;
    evidence.scratchRollback = { fingerprintsEqualPreMigration: JSON.stringify(fp3) === JSON.stringify(fp0), fingerprintsAfterDbCheckEqual: JSON.stringify(fp2) === JSON.stringify(fp0), snapshotEqualPreMigration: snap3.hash === snap0.hash, snapshotHash: snap0.hash, migrationRowDeleted: rowLeft === 0, residual: snapshotDiff(snap0, snap3) };
    if (!evidence.scratchRollback.fingerprintsEqualPreMigration || !evidence.scratchRollback.snapshotEqualPreMigration || !evidence.scratchRollback.fingerprintsAfterDbCheckEqual || rowLeft !== 0) throw new Error('Scratch rollback did not restore the previous state');

    // Negative migrations on the pre-migration state: nothing may be applied.
    await scratch.query('ALTER TABLE catalog_import_batches RENAME CONSTRAINT catalog_import_batches_kind_check TO renamed_kind_check');
    const renamed = await mustFail(scratch, migrationSql, /expected exactly one kind CHECK/, 'product_id');
    await scratch.query('ALTER TABLE catalog_import_batches RENAME CONSTRAINT renamed_kind_check TO catalog_import_batches_kind_check');
    await scratch.query("SET session_replication_role = 'replica'");
    await scratch.query("INSERT INTO products (id, vendor_id, category_id, name, slug, price, width, depth, height, updated_at) VALUES ('neg-other', 'seedfx-vendor', 'seedfx-category', 's', 'neg-other', 1, 1, 1, 1, now())");
    await scratch.query("UPDATE assets_3d SET product_id = 'neg-other' WHERE id = 'seedfx-a-1'");
    await scratch.query("SET session_replication_role = 'origin'");
    const mismatch = await mustFail(scratch, migrationSql, /a pre-existing model is not the model of its source product/, 'product_id');
    await scratch.query("SET session_replication_role = 'replica'");
    await scratch.query("UPDATE assets_3d SET product_id = 'seedfx-p-1' WHERE id = 'seedfx-a-1'");
    await scratch.query("DELETE FROM products WHERE id = 'neg-other'");
    await scratch.query("SET session_replication_role = 'origin'");
    evidence.scratchNegativeMigrations = { renamedKindCheck: renamed, modelOfAnotherProduct: mismatch };
    if (![renamed, mismatch].every((r) => r.refusedAsExpected && r.nothingApplied)) throw new Error('A negative migration was not refused cleanly');

    await scratch.query(migrationSql);
    await scratch.query('INSERT INTO "_prisma_migrations" VALUES ($1)', [MIGRATION]);
    const snap4 = await snapshot(scratch);
    evidence.scratchReapply = { snapshotEqualFirstApply: snap4.hash === snap1.hash, snapshotHash: snap1.hash, fingerprintsEqualFirstApply: JSON.stringify(await fingerprint(scratch, { skip: NEW_TABLES, drop })) === JSON.stringify(fp1) };
    if (snap4.hash !== snap1.hash || !evidence.scratchReapply.fingerprintsEqualFirstApply) throw new Error('Re-apply differs from first apply');
    await removeSeedShapedProvenance(scratch);
    await scratch.end(); scratch = undefined;

    // ---- Phase 3: e2e -----------------------------------------------------------------------------------------------
    // `prisma migrate deploy` also applies later migrations, which may change tables this runner does not prove: skip nothing but the new table.
    const e2eBefore = await fingerprint(e2e, { skip: NEW_TABLES, drop });
    if (!pre.newMigrationApplied) {
      const env = { PATH: input.PATH, HOME: input.HOME, TMPDIR: input.TMPDIR, DATABASE_URL: e2eUrl, PRISMA_HIDE_UPDATE_MESSAGE: '1', CHECKPOINT_DISABLE: '1' };
      const migrate = spawnSync('pnpm', ['--filter', '@keyif/api', 'exec', 'prisma', 'migrate', 'deploy'], { cwd: repoRoot, env, encoding: 'utf8' });
      writeFileSync(join(dir, 'migrate-deploy-e2e.log'), migrate.stdout + migrate.stderr, { mode: 0o600 });
      evidence.e2eMigrateDeployExit = migrate.status;
      if (migrate.status !== 0) throw new Error(`E2E migration failed (exit ${migrate.status}); see migrate-deploy-e2e.log`);
    } else evidence.e2eMigrateDeployExit = 'skipped (already applied)';
    const e2eAfter = await fingerprint(e2e, { skip: NEW_TABLES, drop });
    evidence.e2eMigration = { tables: Object.keys(e2eAfter).length, existingTablesEqual: JSON.stringify(e2eBefore) === JSON.stringify(e2eAfter), perTableBefore: e2eBefore };
    if (!evidence.e2eMigration.existingTablesEqual) throw new Error('E2E existing table fingerprints changed around the migration');
    const post = await historyCheck(e2e, false);
    evidence.e2eHistoryAfter = post;
    if (post.problems.length) throw new Error(`E2E migration history not acceptable after apply: ${post.problems.join('; ')}`);

    evidence.e2eDbCheckExit = await vitest(dir, 'e2e', { DATABASE_URL: e2eUrl, CV2_05V6A_TARGET: 'e2e' });
    if (evidence.e2eDbCheckExit !== 0) throw new Error('DB-check failed on e2e');
  } catch (error) {
    failure = error;
    evidence.failure = error.message;
  } finally {
    if (scratch) await scratch.end().catch(() => undefined);
    if (created && e2e) {
      try { await e2e.query(`DROP DATABASE "${scratchName}" WITH (FORCE)`); evidence.scratchDropped = true; } catch (e) { evidence.dropError = e.message; }
    }
    if (e2e) await e2e.end().catch(() => undefined);
  }
  evidence.after = live();
  evidence.devListenersUnchanged = JSON.stringify(evidence.before) === JSON.stringify(evidence.after);
  writeFileSync(join(dir, 'evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`, { mode: 0o600 });
  console.log(JSON.stringify({ dir, failure: failure && failure.message, scratchDropped: evidence.scratchDropped, scratchDbCheckExit: evidence.scratchDbCheckExit, e2eDbCheckExit: evidence.e2eDbCheckExit, devListenersUnchanged: evidence.devListenersUnchanged }));
  if (!evidence.devListenersUnchanged) console.warn('WARNING: dev listener pids changed (the dev API runs in watch mode; informational, not a failure)');
  process.exitCode = !failure && evidence.scratchDropped ? 0 : 1;
})().catch((error) => { console.error(`RUNNER FAILURE: ${error.message}`); process.exit(1); });
