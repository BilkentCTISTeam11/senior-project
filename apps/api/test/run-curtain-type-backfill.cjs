#!/usr/bin/env node
'use strict';
/**
 * CV2-21 step 21a0 reviewed runner: the frozen backfill and the 0-or-33 guard of 20261110140000_product_curtain_type.
 *
 *   pnpm --filter @keyif/api test:curtain-type-backfill
 *
 * Builds ONE scratch database named `keyif_cv216_scratch_<8hex>` on the local server (host and credentials from DATABASE_URL; the named
 * database in it is never connected to), applies every migration before this one as raw SQL, synthesises the live G3a shape in miniature
 * (OBJECT products in category slug `perde`, each with a catalog_source_models row whose model_key comes from the frozen map; NOT a full
 * importer run), and always drops the scratch database. Scenarios:
 *   A fresh database (no G3a rows)            -> migration applies, 0 curtain rows, no content_version change
 *   B 33 G3a curtains                         -> 33 rows (15 SHEER / 18 DRAPE) equal to the shared constant map, content_version and
 *                                                moderated_version of the 33 unchanged, then the touch trigger is live (a changed type bumps)
 *   C a partial import (1 curtain, canary)    -> the migration RAISES and nothing is applied (no table, no type, no touch function)
 *   D 32 of 33 curtains                       -> RAISES
 *   E 33 keys but one model not in `perde`    -> RAISES (the join requires category_slug = 'perde')
 *   G the INVERSE (the --| lines) removes everything again
 *   F the migration's 33 literals equal CURTAIN_TYPES_G3A (parsed from the SQL text)
 */
const { createHash, randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { join, resolve } = require('node:path');
const { readMigrationDirectories } = require('./migration-history.cjs');

const MIGRATION = '20261110140000_product_curtain_type';
const apiRoot = resolve(__dirname, '..');
const repoRoot = resolve(apiRoot, '../..');
const req = createRequire(join(apiRoot, 'package.json'));
const { Client } = req('pg');
const input = { ...process.env };
req('dotenv').config({ path: [join(apiRoot, '.env'), join(repoRoot, '.env')], processEnv: input, quiet: true });
const base = new URL(input.DATABASE_URL || 'x:');
if (!['postgres:', 'postgresql:'].includes(base.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)) throw new Error('A local Postgres server is required');
const urlFor = (name) => { const u = new URL(base.href); u.pathname = `/${name}`; u.search = ''; return u.href; };

const SCRATCH = /^keyif_cv216_scratch_[0-9a-f]{8}$/;
const names = [];
const migrationRoot = join(apiRoot, 'prisma/migrations');
const all = readMigrationDirectories(migrationRoot).map((d) => d.name).sort();
if (!all.includes(MIGRATION)) throw new Error('migration directory missing');
const prior = all.filter((m) => m < MIGRATION);
const migrationSql = readFileSync(join(migrationRoot, MIGRATION, 'migration.sql'), 'utf8');

// The shared constant, read from the TypeScript module text (no build needed): 'key': 'TYPE',
const mapSrc = readFileSync(join(repoRoot, 'packages/catalog-manifest/src/curtain-types-g3a.ts'), 'utf8');
const MAP = Object.fromEntries([...mapSrc.matchAll(/'(renoda-fixture:model:[a-z0-9-]+)': '(SHEER|DRAPE|BLACKOUT)'/g)].map((m) => [m[1], m[2]]));
const KEYS = Object.keys(MAP).sort();

const results = [];
const ok = (name, detail = '') => { results.push(['PASS', name]); console.log(`PASS ${name}${detail ? ` - ${detail}` : ''}`); };
function assert(cond, message) { if (!cond) throw new Error(message); }

async function admin(sql) {
  const c = new Client({ connectionString: urlFor('postgres') });
  await c.connect();
  try { await c.query(sql); } finally { await c.end(); }
}
async function scratch() {
  const name = `keyif_cv216_scratch_${randomBytes(4).toString('hex')}`;
  assert(SCRATCH.test(name), 'scratch name');
  await admin(`CREATE DATABASE "${name}"`);
  names.push(name);
  const db = new Client({ connectionString: urlFor(name) });
  await db.connect();
  for (const m of prior) await db.query(readFileSync(join(migrationRoot, m, 'migration.sql'), 'utf8'));
  return { name, db };
}
async function drop(name) {
  assert(SCRATCH.test(name), 'refusing to drop a non-scratch database');
  await admin(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
}

/** Fixture rows without the vendor graph: the FK/trigger-free session is used for the INSERTs only (scratch DB). */
async function curtains(db, keys, { notPerde = [] } = {}) {
  await db.query("SET session_replication_role = 'replica'");
  await db.query(`INSERT INTO catalog_import_batches (id, kind, status, profile, tool_commit, plan_sha256, upload_plan_sha256, manifests_sha256, registry_sha256, report_sha256, selection_sha256, counts)
    VALUES ('cfx-batch', 'SEED', 'APPLIED', 'cv2-21a0', 'cv2-21a0', repeat('a',64), repeat('a',64), repeat('a',64), repeat('a',64), repeat('a',64), repeat('a',64), '{}'::jsonb)`);
  for (const [i, key] of keys.entries()) {
    await db.query(`INSERT INTO products (id, vendor_id, category_id, name, slug, price, width, depth, height, kind, status, content_version, moderated_version, updated_at)
      VALUES ($1, 'cfx-vendor', 'cfx-category', $2, $2, 10, 1, 0.1, 2.5, 'OBJECT', 'ACTIVE', 7, 7, now())`, [`cfx-p-${i}`, `cfx-${i}`]);
    await db.query(`INSERT INTO catalog_source_products (id, batch_id, source, product_key, product_id) VALUES ($1, 'cfx-batch', 'renoda-fixture', $2, $3)`, [`cfx-sp-${i}`, `renoda-fixture:family:${createHash('md5').update(key).digest('hex')}`, `cfx-p-${i}`]);
    await db.query(`INSERT INTO catalog_source_models (id, batch_id, source_product_id, product_id, model_key, asset_id, category_slug, mount, record_sha256, licence, attribution, licence_id, licence_url, author, changes, scale_evidence, derivation)
      VALUES ($1, 'cfx-batch', $2, $3, $4, $5, $6, 'wall', repeat('b',64), '{}'::jsonb, 'a', 'CC0-1.0', 'https://example.invalid/l', 'a', 'c', 's', '{}'::jsonb)`,
      [`cfx-m-${i}`, `cfx-sp-${i}`, `cfx-p-${i}`, key, `cfx-a-${i}`, notPerde.includes(key) ? 'kapi' : 'perde']);
  }
  await db.query("SET session_replication_role = 'origin'");
}
const versions = async (db) => (await db.query("SELECT id, content_version, moderated_version FROM products ORDER BY id")).rows;
async function apply(db) {
  await db.query('BEGIN');
  try { await db.query(migrationSql); await db.query('COMMIT'); return null; }
  catch (error) { await db.query('ROLLBACK'); return error; }
}
async function absent(db) {
  const r = await db.query(`SELECT to_regclass('public.product_curtain_specs') AS t, (SELECT count(*) FROM pg_type WHERE typname = 'CurtainType')::int AS ty,
    (SELECT count(*) FROM pg_proc WHERE proname = 'curtain_spec_content_touch')::int AS f`);
  return r.rows[0].t === null && r.rows[0].ty === 0 && r.rows[0].f === 0;
}

async function main() {
  // F: the literals in the SQL text equal the shared map
  const lit = Object.fromEntries([...migrationSql.matchAll(/\('(renoda-fixture:model:[a-z0-9-]+)', '(SHEER|DRAPE|BLACKOUT)'\)/g)].map((m) => [m[1], m[2]]));
  assert(KEYS.length === 33, `the constant map has ${KEYS.length} entries`);
  assert(JSON.stringify(lit, Object.keys(lit).sort()) === JSON.stringify(MAP, KEYS), 'migration literals differ from CURTAIN_TYPES_G3A');
  const counts = Object.values(MAP).reduce((a, t) => ({ ...a, [t]: (a[t] ?? 0) + 1 }), {});
  assert(counts.SHEER === 15 && counts.DRAPE === 18 && !counts.BLACKOUT, `type counts ${JSON.stringify(counts)}`);
  ok('F migration literals equal the shared constant map', '33 entries, 15 SHEER / 18 DRAPE');

  { // A
    const { name, db } = await scratch();
    try {
      const before = await versions(db);
      const err = await apply(db);
      assert(!err, `A: ${err && err.message}`);
      const n = (await db.query('SELECT count(*)::int AS n FROM product_curtain_specs')).rows[0].n;
      assert(n === 0, `A: ${n} rows`);
      assert(JSON.stringify(before) === JSON.stringify(await versions(db)), 'A: versions changed');
      ok('A fresh database: 0 rows');
    } finally { await db.end(); await drop(name); }
  }
  { // B
    const { name, db } = await scratch();
    try {
      await curtains(db, KEYS);
      const before = await versions(db);
      const err = await apply(db);
      assert(!err, `B: ${err && err.message}`);
      const rows = (await db.query(`SELECT s.curtain_type::text AS t, m.model_key FROM product_curtain_specs s JOIN catalog_source_models m ON m.product_id = s.product_id`)).rows;
      assert(rows.length === 33, `B: ${rows.length} rows`);
      assert(rows.every((r) => MAP[r.model_key] === r.t), 'B: a row differs from the map');
      assert(rows.filter((r) => r.t === 'SHEER').length === 15 && rows.filter((r) => r.t === 'DRAPE').length === 18, 'B: split');
      assert(JSON.stringify(before) === JSON.stringify(await versions(db)), 'B: content_version/moderated_version changed by the backfill');
      // the touch trigger is live AFTER the backfill: a changed type bumps, a same-value update does not
      await db.query("UPDATE product_curtain_specs SET curtain_type = curtain_type WHERE product_id = 'cfx-p-0'");
      assert((await versions(db)).find((v) => v.id === 'cfx-p-0').content_version === 7, 'B: same-value update bumped');
      await db.query("UPDATE product_curtain_specs SET curtain_type = 'BLACKOUT' WHERE product_id = 'cfx-p-0'");
      assert((await versions(db)).find((v) => v.id === 'cfx-p-0').content_version === 8, 'B: changed value did not bump');
      ok('B 33 curtains: 33 rows (15 SHEER / 18 DRAPE), versions unchanged, touch trigger live afterwards');
    } finally { await db.end(); await drop(name); }
  }
  { // G the documented INVERSE (the --| lines) undoes the migration
    const { name, db } = await scratch();
    try {
      await db.query('CREATE TABLE IF NOT EXISTS _prisma_migrations (migration_name text)');
      const err = await apply(db);
      assert(!err, `G: ${err && err.message}`);
      const inverse = migrationSql.split('\n').filter((l) => l.startsWith('--| ')).map((l) => l.slice(4)).join('\n');
      assert(/DELETE FROM _prisma_migrations/.test(inverse), 'G: the inverse lacks the _prisma_migrations delete');
      await db.query(`BEGIN;\n${inverse}\nCOMMIT;`);
      assert(await absent(db), 'G: the inverse left objects behind');
      ok('G the documented INVERSE removes the table, type, function and triggers');
    } finally { await db.end(); await drop(name); }
  }
  for (const [label, keys, opts] of [
    ['C partial import (1 canary row)', KEYS.slice(0, 1), {}],
    ['D 32 of 33 curtains', KEYS.slice(0, 32), {}],
    ['E 33 models but one outside perde', KEYS, { notPerde: [KEYS[5]] }],
  ]) {
    const { name, db } = await scratch();
    try {
      await curtains(db, keys, opts);
      const err = await apply(db);
      assert(err && /expected 0 or 33 rows/.test(err.message), `${label}: expected the guard to raise, got ${err && err.message}`);
      assert(await absent(db), `${label}: something was applied`);
      ok(`${label}: the guard raises and nothing is applied`);
    } finally { await db.end(); await drop(name); }
  }
}

main().then(() => console.log(`curtain type backfill: ${results.length} scenarios passed`)).catch((error) => { console.error(`FAIL ${error.message}`); process.exitCode = 1; })
  .finally(async () => { for (const n of names) await drop(n).catch((e) => console.error(`drop ${n}: ${e.message}`)); });
