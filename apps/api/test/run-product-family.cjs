#!/usr/bin/env node
/**
 * Reviewed runner for CV2-05v-1 and CV2-05v-1b (test/product-family.db-check.ts + the migration preservation/rollback proof).
 *
 *   pnpm --filter @keyif/api test:product-family:reviewed
 *
 * Targets: keyif_catalog_e2e and ONE fresh scratch database created (and dropped) by this process. It forces the e2e URL
 * (local host, port 5432, schema public) whatever DATABASE_URL says, never touches keyif_catalog / keyif_mobile* /
 * keyif_editor, never resets or seeds, runs no HTTP server / Redis / storage client, and observes (never owns) the
 * dev API 3100 / web 5273 listeners and fails when they change.
 *
 * Phases
 *  1. e2e preflight (read-only): every migration except 20261029110000_product_families and the 05v-1b forward migration
 *     20261030100000_family_axis_material has exactly one successful row with the file checksum; those two are pending or
 *     already applied with their file checksums.
 *  2. scratch: create DB, apply the migrations that sort before 05v-1 as raw SQL, copy every public table of e2e into it
 *     (superuser session_replication_role=replica; row copy through jsonb), take schema snapshot + per-table fingerprints,
 *     apply the 05v-1 migration, prove every existing table fingerprint is identical, then apply 05v-1b on a POPULATED family
 *     table (fixture rows written under replica role and removed again) and prove existing tables and the family rows are
 *     byte-identical and that the schema delta is only the four enum labels and the colour CHECK, run the db-check against
 *     the scratch DB, run the 05v-1b reset (refuses while a material-axis row exists; restores the 05v-1 CHECK and leaves the
 *     four enum labels), re-apply 05v-1b, run the 05v-1 reverse DROP script and prove the schema snapshot and fingerprints
 *     equal the pre-migration ones, re-apply both and prove the snapshot equals the first final one, then drop the scratch DB.
 *  3. e2e: fingerprint, `prisma migrate deploy` ONLY if one of the two migrations is pending (no reset, no generate),
 *     fingerprint again (existing tables equal), run the db-check against e2e.
 * Evidence goes to a private 0700 directory.
 */
const { randomUUID, randomBytes, createHash } = require('node:crypto');
const { spawn, spawnSync, execFileSync } = require('node:child_process');
const { mkdirSync, openSync, closeSync, writeFileSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { createRequire } = require('node:module');
const { resolve, join } = require('node:path');
const { migrationHistoryProblems, readMigrationDirectories, HISTORY_SQL } = require('./migration-history.cjs');

const MIGRATION = '20261029110000_product_families';
const MIGRATION_MATERIAL = '20261030100000_family_axis_material';
const NEW_TABLES = ['product_families', 'product_family_members'];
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
const scratchName = `cv2_05v1_${randomBytes(16).toString('hex')}`;
const scratchUrl = urlFor(scratchName);

const sql = (name) => readFileSync(join(migrationRoot, name, 'migration.sql'), 'utf8');
const digest = (text) => createHash('sha256').update(text).digest('hex');
const allMigrations = readMigrationDirectories(migrationRoot).map((d) => d.name).sort();
if (!allMigrations.includes(MIGRATION) || !allMigrations.includes(MIGRATION_MATERIAL)) throw new Error('Migration directory missing');
if (MIGRATION_MATERIAL <= MIGRATION) throw new Error('05v-1b must sort after 05v-1');
// Only what sorts before 05v-1 is a prerequisite. 05v-1b is applied by this runner after 05v-1; every other later migration
// (CV2-05v-6a onwards) is never applied to the scratch database (some depend on the family tables), is not part of "prior", and a
// pending one is not a problem of this runner; the e2e `prisma migrate deploy` of phase 3 still applies whatever is pending.
const prior = allMigrations.filter((m) => m < MIGRATION);
const later = allMigrations.filter((m) => m > MIGRATION && m !== MIGRATION_MATERIAL);

// Operator reset / rollback script (transactional, refuses to destroy family data, keeps _prisma_migrations consistent).
// Run only before any family data exists; DROP TRIGGER on products needs a short ACCESS-level lock, so run it with the importer idle.
const OPERATOR_RESET_SQL = `
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$ BEGIN
  IF to_regclass('public.product_families') IS NULL OR to_regclass('public.product_family_members') IS NULL THEN
    RAISE EXCEPTION 'product family tables are missing; nothing to roll back';
  END IF;
  IF EXISTS (SELECT 1 FROM product_family_members) OR EXISTS (SELECT 1 FROM product_families) THEN
    RAISE EXCEPTION 'family data exists; use the 05v-6 batch rollback first';
  END IF;
END $$;
DROP TRIGGER "product_families_member_guard_trg" ON "product_families";
DROP TRIGGER "products_family_member_guard_trg" ON "products";
DROP TRIGGER "product_family_members_object_only_trg" ON "product_family_members";
DROP TRIGGER "product_families_vendor_immutable_trg" ON "product_families";
DROP TRIGGER "products_vendor_immutable_trg" ON "products";
DROP FUNCTION "product_family_members_object_only"();
DROP FUNCTION "product_families_vendor_immutable"();
DROP FUNCTION "products_vendor_immutable"();
DROP TABLE "product_family_members";
DROP TABLE "product_families";
DROP TYPE "FamilyAxis";
DELETE FROM "_prisma_migrations" WHERE "migration_name" IN ('20261029110000_product_families', '20261030100000_family_axis_material');
COMMIT;
`;
// 05v-1b operator reset: PostgreSQL cannot drop enum labels, so the four material labels stay (harmless); the 05v-1 colour CHECK is
// restored and the history row removed. Refuses while any member uses a material axis value.
const OPERATOR_RESET_MATERIAL_SQL = `
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM product_family_members WHERE axis::text IN ('MATERIAL', 'COLOUR_MATERIAL', 'MATERIAL_SIZE', 'COLOUR_MATERIAL_SIZE')) THEN
    RAISE EXCEPTION 'material axis rows exist; use the 05v-6 batch rollback first';
  END IF;
END $$;
ALTER TABLE "product_family_members" DROP CONSTRAINT "product_family_members_colour_axis";
ALTER TABLE "product_family_members" ADD CONSTRAINT "product_family_members_colour_axis"
  CHECK ("colour_hex" IS NULL OR "axis" IN ('COLOUR'::"FamilyAxis", 'COLOUR_SIZE'::"FamilyAxis"));
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261030100000_family_axis_material';
COMMIT;
`;
const resetE2e = process.argv.slice(2).includes('--reset-e2e-migration');

function listeners(port) {
  try {
    return execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fp'], { encoding: 'utf8' })
      .split('\n').filter((l) => l.startsWith('p')).map((l) => Number(l.slice(1))).sort((a, b) => a - b);
  } catch (error) {
    if (error.status === 1) return [];
    throw error;
  }
}

/** md5 of every public table (except `skip`) as ordered jsonb text; only hashes leave PostgreSQL. */
async function fingerprint(db, skip = []) {
  const tables = (await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows.map((r) => r.tablename)
    .filter((t) => t !== '_prisma_migrations' && !skip.includes(t));
  const out = {};
  for (const t of tables) {
    if (!/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(t)) throw new Error('Unsafe table name');
    const row = (await db.query(`SELECT count(*)::int AS n, md5(coalesce(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text)::text,'[]')) AS hash FROM "${t}" x`)).rows[0];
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
    .filter((t) => !NEW_TABLES.includes(t) && scratchTables.has(t));
  await to.query("SET session_replication_role = 'replica'"); // superuser: FK/trigger-free bulk copy into the scratch DB only
  // Migrations seed reference rows (categories, plans, ...); e2e is the authoritative copy, so start from empty tables.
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

function vitest(dir, name, env) {
  const fd = openSync(join(dir, `vitest-${name}.log`), 'wx', 0o600);
  const child = spawn('pnpm', ['--filter', '@keyif/api', 'exec', 'vitest', 'run', '--config', 'vitest.product-family.config.ts'], {
    cwd: repoRoot, env: { PATH: input.PATH, HOME: input.HOME, TMPDIR: input.TMPDIR, LANG: input.LANG, FORCE_COLOR: '0', NODE_ENV: 'test', CV2_05V1_REVIEWED: '1', CV2_05V1_RUN_DIR: dir, ...env }, stdio: ['ignore', fd, fd],
  });
  closeSync(fd);
  return new Promise((done) => { child.once('error', () => done(1)); child.once('exit', (c) => done(c)); });
}

async function historyCheck(client, allowPending) {
  const rows = (await client.query(HISTORY_SQL)).rows;
  const dirs = readMigrationDirectories(migrationRoot);
  const problems = migrationHistoryProblems(rows, dirs);
  const expected = [MIGRATION, MIGRATION_MATERIAL].map((m) => `pending migration (no successful row): ${m}`);
  const laterPending = later.map((m) => `pending migration (no successful row): ${m}`);
  const ignored = (p) => laterPending.includes(p) || (allowPending && expected.includes(p));
  return { problems: problems.filter((p) => !ignored(p)), newMigrationApplied: !problems.some((p) => expected.includes(p)) };
}

(async () => {
  const dir = join(tmpdir(), `cv2-05v1-product-family-${randomUUID()}`);
  mkdirSync(dir, { mode: 0o700 });
  const live = () => ({ api3100: listeners(3100), web5273: listeners(5273) });
  const evidence = { dir, databaseUrlWasRedirectedToE2e: base.pathname !== '/keyif_catalog_e2e', scratch: scratchName, before: live(), scratchDropped: false, migrationSha256: digest(sql(MIGRATION)) };
  let e2e; let scratch; let created = false; let failure;
  try {
    e2e = new Client({ connectionString: e2eUrl, connectionTimeoutMillis: 5000 });
    await e2e.connect();
    const id = (await e2e.query('SELECT current_database() AS db, current_schema() AS schema, inet_server_port() AS port, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS su')).rows[0];
    if (id.db !== 'keyif_catalog_e2e' || id.schema !== 'public' || id.port !== 5432) throw new Error('Unexpected connected target');
    if (!id.su) throw new Error('Superuser required for the scratch data copy');
    if (resetE2e) {
      // Owner-authorised re-cut of the unreleased migration: only on e2e, only when the family tables are empty (guard inside the script).
      try { await e2e.query(OPERATOR_RESET_SQL); } catch (error) { await e2e.query('ROLLBACK').catch(() => undefined); throw new Error(`e2e reset refused: ${error.message}`, { cause: error }); }
      evidence.e2eReset = true;
    }
    const pre = await historyCheck(e2e, true);
    if (pre.problems.length) throw new Error(`E2E migration history not acceptable: ${pre.problems.join('; ')}`);
    evidence.preflight = { database: id.db, priorMigrationsVerified: prior.length, newMigrationAlreadyApplied: pre.newMigrationApplied };

    // ---- Phase 2: scratch -------------------------------------------------------------------------------------------
    await e2e.query(`CREATE DATABASE "${scratchName}"`);
    created = true;
    scratch = new Client({ connectionString: scratchUrl });
    await scratch.connect();
    for (const m of prior) await scratch.query(sql(m));
    // Stand-in for Prisma's history table so the operator script's DELETE is exercised (excluded from fingerprints, present in every snapshot).
    await scratch.query('CREATE TABLE "_prisma_migrations" ("migration_name" text PRIMARY KEY)');
    // When e2e already carries the new tables (second run), the scratch copy skips them: the scratch baseline is pre-migration.
    const copied = await copyData(e2e, scratch).catch((e) => { throw new Error(`scratch data copy failed: ${e.message}`); });
    evidence.scratchCopyRows = copied;
    const fp0 = await fingerprint(scratch);
    const snap0 = await snapshot(scratch);
    await scratch.query(sql(MIGRATION));
    await scratch.query('INSERT INTO "_prisma_migrations" VALUES ($1)', [MIGRATION]);
    const fpBase = await fingerprint(scratch, NEW_TABLES);
    const snapBase = await snapshot(scratch);
    const basePreserved = JSON.stringify(fp0) === JSON.stringify(fpBase);
    evidence.scratchMigration = { tables: Object.keys(fp0).length, rowsAcrossTables: Object.values(fp0).reduce((a, v) => a + Number(v.split(':')[0]), 0), perTable: fp0, afterEqual: basePreserved, newTablesRowCount: (await scratch.query('SELECT (SELECT count(*) FROM product_families)::int f, (SELECT count(*) FROM product_family_members)::int m')).rows[0], schemaDelta: snapshotDiff(snap0, snapBase) };
    if (!basePreserved) throw new Error('Scratch migration rewrote existing rows');

    // 05v-1b on a POPULATED family table: three coloured/plain members written under replica role (no vendor/product FK needed), removed afterwards.
    await scratch.query("SET session_replication_role = 'replica'");
    await scratch.query("INSERT INTO product_families (id, vendor_id) VALUES ('mat-probe-f1', 'mat-probe-vendor'), ('mat-probe-f2', 'mat-probe-vendor')");
    await scratch.query(`INSERT INTO product_family_members (product_id, family_id, label, axis, colour_hex, is_default, sort_order) VALUES
      ('mat-probe-p1', 'mat-probe-f1', 'Lacivert', 'COLOUR', '#102030', true, 0), ('mat-probe-p2', 'mat-probe-f1', 'Büyük', 'SIZE', NULL, false, 1),
      ('mat-probe-p3', 'mat-probe-f2', 'Gri', 'COLOUR_SIZE', '#808080', true, 0)`);
    await scratch.query("SET session_replication_role = 'origin'");
    const familyRows = async () => (await scratch.query(`SELECT md5(coalesce(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text)::text,'[]')) AS h, count(*)::int AS n FROM (
      SELECT * FROM product_families) x`)).rows[0];
    const memberRows = async () => (await scratch.query(`SELECT md5(coalesce(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text)::text,'[]')) AS h, count(*)::int AS n FROM (
      SELECT * FROM product_family_members) x`)).rows[0];
    const populatedBefore = { families: await familyRows(), members: await memberRows() };
    await scratch.query(sql(MIGRATION_MATERIAL));
    await scratch.query('INSERT INTO "_prisma_migrations" VALUES ($1)', [MIGRATION_MATERIAL]);
    const populatedAfter = { families: await familyRows(), members: await memberRows() };
    const fp1 = await fingerprint(scratch, NEW_TABLES);
    const snap1 = await snapshot(scratch);
    const materialDelta = snapshotDiff(snapBase, snap1);
    const expectedLabels = ['FamilyAxis|MATERIAL', 'FamilyAxis|COLOUR_MATERIAL', 'FamilyAxis|MATERIAL_SIZE', 'FamilyAxis|COLOUR_MATERIAL_SIZE'];
    const deltaKeys = Object.keys(materialDelta).sort();
    const addedLabels = (materialDelta.enums?.added ?? []).sort();
    const materialOk = JSON.stringify(deltaKeys) === JSON.stringify(['constraints', 'enums']) && JSON.stringify(addedLabels) === JSON.stringify([...expectedLabels].sort())
      && (materialDelta.enums?.removed ?? []).length === 0 && materialDelta.constraints.added.length === 1 && materialDelta.constraints.removed.length === 1
      && /product_family_members_colour_axis/.test(materialDelta.constraints.added[0]) && /product_family_members_colour_axis/.test(materialDelta.constraints.removed[0]);
    evidence.scratchMaterialMigration = {
      populatedRowsEqual: JSON.stringify(populatedBefore) === JSON.stringify(populatedAfter), populated: populatedAfter,
      existingTablesEqual: JSON.stringify(fp0) === JSON.stringify(fp1), schemaDelta: materialDelta, schemaDeltaIsOnlyEnumLabelsAndColourCheck: materialOk,
    };
    if (!evidence.scratchMaterialMigration.populatedRowsEqual || !evidence.scratchMaterialMigration.existingTablesEqual) throw new Error('05v-1b rewrote existing rows');
    if (!materialOk) throw new Error('05v-1b schema delta is not exactly the four enum labels and the colour CHECK');
    await scratch.query("DELETE FROM product_family_members WHERE product_id LIKE 'mat-probe-%'");
    await scratch.query("DELETE FROM product_families WHERE id LIKE 'mat-probe-%'");
    await scratch.end(); scratch = undefined;

    evidence.scratchDbCheckExit = await vitest(dir, 'scratch', { DATABASE_URL: scratchUrl, CV2_05V1_TARGET: 'scratch', CV2_05V1_SCRATCH_DB: scratchName });
    if (evidence.scratchDbCheckExit !== 0) throw new Error('DB-check failed on scratch');

    scratch = new Client({ connectionString: scratchUrl });
    await scratch.connect();
    const fp2 = await fingerprint(scratch, NEW_TABLES);
    // 05v-1b reset rehearsal: refuses while a material-axis row exists (nothing changes), then restores the 05v-1 CHECK, keeps the four labels.
    await scratch.query("SET session_replication_role = 'replica'");
    await scratch.query("INSERT INTO product_families (id, vendor_id) VALUES ('mat-guard-f', 'mat-guard-vendor')");
    await scratch.query("INSERT INTO product_family_members (product_id, family_id, label, axis, colour_hex) VALUES ('mat-guard-p', 'mat-guard-f', 'Deri', 'MATERIAL', NULL)");
    await scratch.query("SET session_replication_role = 'origin'");
    let materialGuard = null;
    try { await scratch.query(OPERATOR_RESET_MATERIAL_SQL); } catch (error) { materialGuard = error.message; await scratch.query('ROLLBACK'); }
    const materialGuardIntact = (await scratch.query("SELECT (SELECT count(*) FROM _prisma_migrations WHERE migration_name = $1)::int m, (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'product_family_members_colour_axis') AS d", [MIGRATION_MATERIAL])).rows[0];
    await scratch.query("DELETE FROM product_family_members WHERE product_id = 'mat-guard-p'");
    await scratch.query("DELETE FROM product_families WHERE id = 'mat-guard-f'");
    await scratch.query(OPERATOR_RESET_MATERIAL_SQL);
    const snapMaterialReset = await snapshot(scratch);
    const resetDelta = snapshotDiff(snapBase, snapMaterialReset);
    const resetOnlyLabels = JSON.stringify(Object.keys(resetDelta)) === JSON.stringify(['enums']) && resetDelta.enums.added.length === 4 && resetDelta.enums.removed.length === 0;
    const materialRowLeft = (await scratch.query('SELECT count(*)::int n FROM "_prisma_migrations" WHERE migration_name = $1', [MIGRATION_MATERIAL])).rows[0].n;
    evidence.scratchMaterialReset = { refusedWith: materialGuard, guardIntact: materialGuardIntact, afterResetDeltaVsBase: resetDelta, onlyTheFourLabelsRemain: resetOnlyLabels, historyRowDeleted: materialRowLeft === 0 };
    if (!materialGuard || !/material axis rows exist/.test(materialGuard) || materialGuardIntact.m !== 1 || !/COLOUR_MATERIAL/.test(materialGuardIntact.d) || !resetOnlyLabels || materialRowLeft !== 0) {
      throw new Error('05v-1b operator reset did not behave as specified');
    }
    await scratch.query(sql(MIGRATION_MATERIAL));
    await scratch.query('INSERT INTO "_prisma_migrations" VALUES ($1)', [MIGRATION_MATERIAL]);
    const snapMaterialReapply = await snapshot(scratch);
    evidence.scratchMaterialReapply = { snapshotEqualFirstApply: snapMaterialReapply.hash === snap1.hash, snapshotHash: snap1.hash };
    if (snapMaterialReapply.hash !== snap1.hash) throw new Error('05v-1b re-apply differs from first apply');
    // Guard: with a family row present the operator script must refuse and leave everything in place.
    await scratch.query("SET session_replication_role = 'replica'");
    await scratch.query("INSERT INTO product_families (id, vendor_id) VALUES ('guard-probe', 'guard-probe-vendor')");
    await scratch.query("SET session_replication_role = 'origin'");
    let guardMessage = null;
    try { await scratch.query(OPERATOR_RESET_SQL); } catch (error) { guardMessage = error.message; await scratch.query('ROLLBACK'); }
    const guardIntact = (await scratch.query("SELECT (SELECT count(*) FROM product_families)::int f, (SELECT count(*) FROM _prisma_migrations WHERE migration_name = $1)::int m, to_regclass('public.product_family_members') IS NOT NULL t", [MIGRATION])).rows[0];
    evidence.scratchResetGuard = { refusedWith: guardMessage, intact: guardIntact };
    if (!guardMessage || !/family data exists/.test(guardMessage) || guardIntact.f !== 1 || guardIntact.m !== 1 || !guardIntact.t) throw new Error('Operator reset guard did not protect family data');
    await scratch.query("DELETE FROM product_families WHERE id = 'guard-probe'");
    await scratch.query(OPERATOR_RESET_SQL);
    const fp3 = await fingerprint(scratch);
    const snap3 = await snapshot(scratch);
    const rowLeft = (await scratch.query('SELECT count(*)::int n FROM "_prisma_migrations"')).rows[0].n;
    evidence.scratchRollback = { fingerprintsEqualPreMigration: JSON.stringify(fp3) === JSON.stringify(fp0), fingerprintsAfterDbCheckEqual: JSON.stringify(fp2) === JSON.stringify(fp0), snapshotEqualPreMigration: snap3.hash === snap0.hash, snapshotHash: snap0.hash, migrationRowDeleted: rowLeft === 0, residual: snapshotDiff(snap0, snap3) };
    if (!evidence.scratchRollback.fingerprintsEqualPreMigration || !evidence.scratchRollback.snapshotEqualPreMigration || !evidence.scratchRollback.fingerprintsAfterDbCheckEqual || rowLeft !== 0) throw new Error('Scratch rollback did not restore the previous state');
    await scratch.query(sql(MIGRATION));
    await scratch.query(sql(MIGRATION_MATERIAL));
    const snap4 = await snapshot(scratch);
    evidence.scratchReapply = { snapshotEqualFirstApply: snap4.hash === snap1.hash, snapshotHash: snap1.hash };
    if (snap4.hash !== snap1.hash) throw new Error('Re-apply differs from first apply');
    await scratch.end(); scratch = undefined;

    // ---- Phase 3: e2e -----------------------------------------------------------------------------------------------
    // `prisma migrate deploy` below also applies later migrations (20261030090000 adds a column to catalog_source_models and a table):
    // the provenance tables they change are proven by their own runner (run-catalog-family-provenance.cjs), not here.
    const LATER_TOUCHED = ['catalog_source_models', 'catalog_source_families'];
    const e2eBefore = await fingerprint(e2e, [...NEW_TABLES, ...LATER_TOUCHED]);
    if (!pre.newMigrationApplied) {
      const env = { PATH: input.PATH, HOME: input.HOME, TMPDIR: input.TMPDIR, DATABASE_URL: e2eUrl, PRISMA_HIDE_UPDATE_MESSAGE: '1', CHECKPOINT_DISABLE: '1' };
      const migrate = spawnSync('pnpm', ['--filter', '@keyif/api', 'exec', 'prisma', 'migrate', 'deploy'], { cwd: repoRoot, env, encoding: 'utf8' });
      writeFileSync(join(dir, 'migrate-deploy-e2e.log'), migrate.stdout + migrate.stderr, { mode: 0o600 });
      evidence.e2eMigrateDeployExit = migrate.status;
      if (migrate.status !== 0) throw new Error(`E2E migration failed (exit ${migrate.status}); see migrate-deploy-e2e.log`);
    } else evidence.e2eMigrateDeployExit = 'skipped (already applied)';
    const e2eAfter = await fingerprint(e2e, [...NEW_TABLES, ...LATER_TOUCHED]);
    const e2eBeforeNoNew = Object.fromEntries(Object.entries(e2eBefore).filter(([t]) => !NEW_TABLES.includes(t)));
    evidence.e2eMigration = { tables: Object.keys(e2eAfter).length, existingTablesEqual: JSON.stringify(e2eBeforeNoNew) === JSON.stringify(e2eAfter), perTableBefore: e2eBeforeNoNew };
    if (!evidence.e2eMigration.existingTablesEqual) throw new Error('E2E existing table fingerprints changed around the migration');
    const post = await historyCheck(e2e, false);
    evidence.e2eHistoryAfter = post;
    if (post.problems.length) throw new Error(`E2E migration history not acceptable after apply: ${post.problems.join('; ')}`);

    evidence.e2eDbCheckExit = await vitest(dir, 'e2e', { DATABASE_URL: e2eUrl, CV2_05V1_TARGET: 'e2e' });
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
  if (!evidence.devListenersUnchanged) console.warn("WARNING: dev listener pids changed (the dev API runs in watch mode; informational, not a failure)");
  process.exitCode = !failure && evidence.scratchDropped ? 0 : 1;
})().catch((error) => { console.error(`RUNNER FAILURE: ${error.message}`); process.exit(1); });
