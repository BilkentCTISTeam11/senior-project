#!/usr/bin/env node
'use strict';
/**
 * Migration chain checks (CV2-03r, CI step "Migration chain"). Builds disposable `chain_<hex>` databases on the local
 * Postgres server, runs the real `prisma migrate deploy` against them and always drops them again. It never touches a
 * named database: the connection in DATABASE_URL only supplies host, port and credentials, and the maintenance database
 * `postgres` is used to create and drop the scratch databases.
 *
 *   pnpm --filter @keyif/api test:migration-chain                 # base = CHAIN_BASE_REF or origin/main
 *   CHAIN_BASE_REF=<sha|tag> pnpm --filter @keyif/api test:migration-chain
 *
 *  S1 empty -> head with `migrate deploy` (regression for `type "ProductKind" already exists` when two branches
 *     created the same type); `migrate status` is clean.
 *  S2 base -> head, the live path: the migration directories of the BASE ref (git archive) are deployed, fixtures that are
 *     valid on the base schema (test/fixtures/chain-base.sql, versioned with the BASE) are inserted, then head is deployed. The fixture rows must
 *     be byte-identical afterwards and `migrate status` clean. The base is a parameter, so this is a standing job.
 *  S2b fail-closed: the same base with a row that PR #25 accepts but the integrity rules refuse (SURFACE stock) must stop
 *     the head deploy at the preflight with nothing applied, and the standalone live precheck must name the row. It skips itself
 *     (retired) when the base already carries `products_surface_commercial`, i.e. once the integrity migration is on the base.
 *  S3 row-level contract on the S1 database (own head-schema fixture test/fixtures/chain-head.sql): every DB guard users can reach is exercised (kind immutability, spec
 *     consistency at commit, object-only associations, commercial shape, dimensions, targets, paint, delete guard,
 *     content version), including an autocommit SURFACE insert, which must be refused.
 *  S4 drift: `prisma migrate diff --from-migrations ... --to-schema ... --exit-code` through a shadow database
 *     (`datasource.shadowDatabaseUrl` of a CI-only config; Prisma 7 has no --shadow-database-url flag). It cannot see
 *     CHECKs or triggers, so it complements S3.
 *  S5 immutability: no migration directory that exists on the base was modified or deleted.
 *  S6 data parity: the S1 database (empty -> head) and the S2 database (base -> head) hold identical `categories` and
 *     `category_placement_rules` rows (compared by slug, without ids and timestamps). A migration that seeds data and sorts before
 *     other seeding migrations would otherwise leave fresh and upgraded databases with different rules. It also proves that the
 *     alignment migration 20261029100000_capture_rules_align_v2 moves only rows that still hold the exact M8-20 values.
 *
 *  S7 P3-0 homes backfill: migrations before 20261031090000_homes, then rooms/designs/a template/an orphan, then the homes
 *     migration; checks the one-room homes (ids reuse rooms.id), design home_id, skipped template/orphan and the user
 *     cascade. S7b: an unlinkable design (owned template room) must make the DO $$ assertion abort the whole migration.
 *  S8 P3-2a home capture: migrations before 20261031100000_home_capture, then a home with two spaces and a USER-era
 *     connection, then the migration; old rows become source USER, capture_managed false, capture_key NULL, anchors 0;
 *     the plain unique index allows many NULL keys, refuses a duplicate key and a non-UUID key; `migrate status` clean.
 *
 * S2 and S5 are skipped (and say so) when no base ref can be resolved, e.g. the first push of a branch.
 */
const { execFileSync, spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');

const apiRoot = resolve(__dirname, '..');
const repoRoot = resolve(apiRoot, '../..');
const req = createRequire(join(apiRoot, 'package.json'));
const { Client } = req('pg');
const prismaBin = join(apiRoot, 'node_modules/.bin/prisma');
const headMigrations = join(apiRoot, 'prisma/migrations');
const headSchema = join(apiRoot, 'prisma/schema.prisma');

const input = { ...process.env };
req('dotenv').config({ path: [join(apiRoot, '.env'), join(repoRoot, '.env')], processEnv: input, quiet: true });

const LOCAL = ['localhost', '127.0.0.1', '[::1]', '::1'];
const serverUrl = (() => {
  let url;
  try { url = new URL(input.DATABASE_URL); } catch { throw new Error('DATABASE_URL is required (only its host and credentials are used)'); }
  if (!LOCAL.includes(url.hostname) || !['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('A local Postgres server is required');
  return url;
})();
const urlFor = (name) => { const u = new URL(serverUrl.href); u.pathname = `/${name}`; u.search = ''; return u.href; };
const SCRATCH = /^chain_[0-9a-f]{8}$/;
const created = [];
const tmpDirs = [];
const results = [];

const log = (message) => console.log(message);
function record(scenario, status, detail = '') {
  results.push({ scenario, status, detail });
  log(`${status === 'ok' ? 'PASS' : status === 'skip' ? 'SKIP' : 'FAIL'} ${scenario}${detail ? ` - ${detail}` : ''}`);
}

async function admin(sql) {
  const client = new Client({ connectionString: urlFor('postgres') });
  await client.connect();
  try { await client.query(sql); } finally { await client.end(); }
}
async function createScratch() {
  const name = `chain_${randomBytes(4).toString('hex')}`;
  if (!SCRATCH.test(name)) throw new Error('Unexpected scratch name');
  await admin(`CREATE DATABASE ${name}`);
  created.push(name);
  return name;
}
async function dropScratch(name) {
  if (!SCRATCH.test(name)) throw new Error(`Refusing to drop ${name}`);
  await admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
}
async function connect(name) {
  const client = new Client({ connectionString: urlFor(name) });
  await client.connect();
  return client;
}

function tempDir(label) {
  const dir = mkdtempSync(join(tmpdir(), `${label}-`));
  tmpDirs.push(dir);
  return dir;
}
/** A throw-away Prisma config for one database / migration directory pair (the project config reads DATABASE_URL). */
function writeConfig(dir, { migrations, database, shadow }) {
  const file = join(dir, 'prisma.chain.config.mjs');
  writeFileSync(file, `export default ${JSON.stringify({
    schema: headSchema,
    migrations: { path: migrations },
    datasource: { url: urlFor(database), ...(shadow ? { shadowDatabaseUrl: urlFor(shadow) } : {}) },
  }, null, 2)};\n`);
  return file;
}
function prisma(args, config) {
  const env = { PATH: input.PATH, HOME: input.HOME, DATABASE_URL: serverUrl.href };
  const result = spawnSync(prismaBin, [...args, '--config', config], { cwd: apiRoot, env, encoding: 'utf8' });
  return { status: result.status, out: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}
function deploy(database, migrations) {
  const dir = tempDir('chain-cfg');
  const result = prisma(['migrate', 'deploy'], writeConfig(dir, { migrations, database }));
  if (result.status !== 0) throw new Error(`migrate deploy failed:\n${result.out.slice(-1500)}`);
}
function assertStatusClean(database, migrations) {
  const dir = tempDir('chain-cfg');
  const result = prisma(['migrate', 'status'], writeConfig(dir, { migrations, database }));
  if (result.status !== 0 || !/Database schema is up to date/.test(result.out)) throw new Error(`migrate status is not clean:\n${result.out.slice(-1000)}`);
}
const directoriesOf = (dir) => readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && /^\d/.test(e.name)).map((e) => e.name).sort();
const git = (args) => execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' });

function resolveBase() {
  const wanted = (input.CHAIN_BASE_REF || '').trim() || 'origin/main';
  if (/^0+$/.test(wanted)) return null;
  try { return git(['rev-parse', '--verify', '--quiet', `${wanted}^{commit}`]).trim(); } catch { return null; }
}

// ───────────────────────────────────────── S1
async function s1() {
  const name = await createScratch();
  deploy(name, headMigrations);
  const client = await connect(name);
  try {
    const { rows } = await client.query('SELECT count(*)::int AS n FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL');
    const dirs = directoriesOf(headMigrations);
    if (rows[0].n !== dirs.length) throw new Error(`${rows[0].n} migrations applied, ${dirs.length} directories`);
  } finally { await client.end(); }
  assertStatusClean(name, headMigrations);
  record('S1 empty -> head (migrate deploy)', 'ok', `${directoriesOf(headMigrations).length} migrations`);
  return name;
}

// ───────────────────────────────────────── S2
const FINGERPRINT_TABLES = [
  ['products', 'id'], ['product_surface_specs', 'product_id'], ['product_opening_specs', 'product_id'],
  ['product_variants', 'id'], ['product_images', 'id'], ['designs', 'id'],
];
/** The columns a table has on the schema it is read from (head adds columns; only the base ones are compared). */
async function columnsOf(client, table) {
  const exists = (await client.query('SELECT to_regclass($1) AS r', [`public.${table}`])).rows[0].r;
  if (!exists) return null;
  return (await client.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position`, [table])).rows.map((r) => r.column_name);
}
async function tableHash(client, table, key, cols) {
  const list = cols.map((c) => `"${c}"`).join(', ');
  const { rows } = await client.query(`SELECT count(*)::int AS n, md5(COALESCE(string_agg(row(${list})::text, '|' ORDER BY "${key}"), '')) AS h FROM "${table}" WHERE "${key}"::text LIKE 'chain-%'`);
  return `${rows[0].n}:${rows[0].h}`;
}
async function s2(base) {
  const dir = tempDir('chain-base');
  execFileSync('sh', ['-c', `git archive ${base} apps/api/prisma/migrations | tar -x -C "${dir}"`], { cwd: repoRoot });
  const baseMigrations = join(dir, 'apps/api/prisma/migrations');
  if (!existsSync(baseMigrations)) throw new Error('The base ref has no migration directory');
  const name = await createScratch();
  deploy(name, baseMigrations);
  const client = await connect(name);
  let before;
  const baseCols = {};
  try {
    await client.query(readFileSync(join(__dirname, 'fixtures/chain-base.sql'), 'utf8'));
    before = {};
    for (const [table, key] of FINGERPRINT_TABLES) {
      const cols = await columnsOf(client, table);
      if (!cols) continue;
      baseCols[table] = cols;
      before[table] = await tableHash(client, table, key, cols);
    }
  } finally { await client.end(); }
  deploy(name, headMigrations);
  const after = await connect(name);
  try {
    const now = {};
    for (const [table, key] of FINGERPRINT_TABLES) if (baseCols[table]) now[table] = await tableHash(after, table, key, baseCols[table]);
    for (const table of Object.keys(before)) if (before[table] !== now[table]) throw new Error(`${table} changed across the base -> head deploy (${before[table]} -> ${now[table]})`);
    const kinds = (await after.query(`SELECT id, kind::text AS kind FROM products WHERE id LIKE 'chain-%' ORDER BY id`)).rows;
    if (!kinds.find((r) => r.id === 'chain-obj' && r.kind === 'OBJECT')) throw new Error('chain-obj lost its kind');
    if (baseCols.product_surface_specs && !kinds.find((r) => r.id === 'chain-surf' && r.kind === 'SURFACE')) throw new Error('chain-surf lost its kind');
    const history = (await after.query('SELECT count(*)::int AS n FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL')).rows[0].n;
    if (history !== directoriesOf(headMigrations).length) throw new Error(`${history} applied migrations after the head deploy`);
  } finally { await after.end(); }
  assertStatusClean(name, headMigrations);
  record('S2 base -> head (live path)', 'ok', `base ${base.slice(0, 9)}, ${directoriesOf(baseMigrations).length} -> ${directoriesOf(headMigrations).length} migrations, fixtures unchanged`);
  return name;
}

// S2b fail-closed: a base database holding a row that PR #25 accepts but the integrity rules refuse must stop the head
// deploy at the migration preflight (no repair, no partial apply), and the standalone live precheck must say the same.
async function s2b(base) {
  const dir = tempDir('chain-base');
  execFileSync('sh', ['-c', `git archive ${base} apps/api/prisma/migrations | tar -x -C "${dir}"`], { cwd: repoRoot });
  const baseMigrations = join(dir, 'apps/api/prisma/migrations');
  const name = await createScratch();
  deploy(name, baseMigrations);
  const client = await connect(name);
  try {
    await client.query(readFileSync(join(__dirname, 'fixtures/chain-base.sql'), 'utf8'));
    const hasSpecs = (await client.query("SELECT to_regclass('public.product_surface_specs') AS r")).rows[0].r;
    if (!hasSpecs) { record('S2b fail-closed on a violating base row', 'skip', 'the base has no surface spec table'); return; }
    // This scenario retires itself: once the base carries the integrity rules (after the migration reached main) the
    // violating UPDATE below is refused by the base itself, so there is nothing left for the head deploy to prove.
    const guarded = (await client.query("SELECT count(*)::int AS n FROM pg_constraint WHERE conname = 'products_surface_commercial'")).rows[0].n;
    if (guarded > 0) { record('S2b fail-closed on a violating base row', 'skip', 'the base already carries the integrity rules (retired scenario)'); return; }
    await client.query("UPDATE products SET stock = 3 WHERE id = 'chain-surf'"); // valid for PR #25, refused by products_surface_commercial
    const precheck = readFileSync(join(apiRoot, 'prisma/preconditions/20261027213000_surface_integrity.precheck.sql'), 'utf8');
    let precheckMessage = '';
    try { await client.query(precheck); } catch (error) { precheckMessage = error.message; await client.query('ROLLBACK').catch(() => undefined); }
    if (!/surface_integrity preflight: 1 SURFACE product\(s\) violate the commercial shape.*chain-surf/.test(precheckMessage)) throw new Error(`the live precheck did not name the row: ${precheckMessage}`);
  } finally { await client.end(); }
  const cfgDir = tempDir('chain-cfg');
  const result = prisma(['migrate', 'deploy'], writeConfig(cfgDir, { migrations: headMigrations, database: name }));
  if (result.status === 0) throw new Error('the head deploy accepted a violating row');
  if (!/surface_integrity preflight/.test(result.out)) throw new Error(`the head deploy failed for another reason:\n${result.out.slice(-1000)}`);
  const after = await connect(name);
  try {
    const constraints = (await after.query("SELECT count(*)::int AS n FROM pg_constraint WHERE conname IN ('products_dims_positive_finite', 'products_surface_commercial')")).rows[0].n;
    if (constraints !== 0) throw new Error('the failed migration left constraints behind');
    const stock = (await after.query("SELECT stock FROM products WHERE id = 'chain-surf'")).rows[0].stock;
    if (stock !== 3) throw new Error('the failed migration repaired the row');
  } finally { await after.end(); }
  record('S2b fail-closed on a violating base row', 'ok', 'preflight refused, nothing applied, row untouched, precheck agrees');
}

// ───────────────────────────────────────── S3
async function expectRefused(client, label, statements, constraint, { commit = true } = {}) {
  await client.query('BEGIN');
  try {
    for (const sql of statements) await client.query(sql);
    if (commit) await client.query('COMMIT');
    else await client.query('ROLLBACK');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    const hit = error.constraint === constraint || (error.message || '').includes(constraint);
    if (!hit) throw new Error(`${label}: refused by "${error.constraint || error.message}", expected ${constraint}`, { cause: error });
    return;
  }
  throw new Error(`${label}: was accepted, expected ${constraint}`);
}
async function expectAccepted(client, label, statements) {
  await client.query('BEGIN');
  try {
    for (const sql of statements) await client.query(sql);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw new Error(`${label}: refused (${error.constraint || error.message})`, { cause: error });
  }
}
const PRODUCT = (id, kind, extra = '') =>
  `INSERT INTO products (id, vendor_id, category_id, name, slug, price, width, depth, height, kind, updated_at) VALUES ('${id}', 'chain-vendor', 'chain-cat', '${id}', '${id}', 10, 1, 1, ${kind === 'SURFACE' ? 0.01 : 1}, '${kind}', now())${extra}`;
const SPEC = (id, targets = "ARRAY['FLOOR']") =>
  `INSERT INTO product_surface_specs (product_id, targets, price_unit, repeat_width, repeat_height) VALUES ('${id}', ${targets}::"SurfaceTarget"[], 'M2', 1, 1)`;

async function s3(name) {
  const client = await connect(name);
  let count = 0;
  const refused = async (...args) => { await expectRefused(client, ...args); count++; };
  const accepted = async (...args) => { await expectAccepted(client, ...args); count++; };
  try {
    await client.query(readFileSync(join(__dirname, 'fixtures/chain-head.sql'), 'utf8'));
    // identity
    await refused('kind SURFACE -> OBJECT', ["UPDATE products SET kind = 'OBJECT' WHERE id = 'chain-surf'"], 'products_kind_immutable');
    await refused('kind OBJECT -> SURFACE', ["UPDATE products SET kind = 'SURFACE' WHERE id = 'chain-obj'"], 'products_kind_immutable');
    await accepted('same-kind update', ["UPDATE products SET kind = 'SURFACE', name = 'Chain parquet 2' WHERE id = 'chain-surf'"]);
    // spec consistency (deferred: judged at commit)
    await refused('OBJECT with a surface spec', [PRODUCT('chain-x1', 'OBJECT'), SPEC('chain-x1')], 'product_surface_spec_object_forbidden');
    await refused('autocommit SURFACE insert without a spec', [PRODUCT('chain-x2', 'SURFACE')], 'product_surface_spec_required');
    await accepted('SURFACE and spec in one transaction', [PRODUCT('chain-x3', 'SURFACE'), SPEC('chain-x3')]);
    await accepted('variant on a SURFACE', [`INSERT INTO product_variants (id, product_id, name, type, value) VALUES ('chain-x3-v', 'chain-x3', 'Finish', 'FINISH', 'gloss')`]);
    await accepted('hard delete cascades the spec', ["DELETE FROM products WHERE id = 'chain-x3'"]);
    // object-only associations
    await refused('bundle member = SURFACE', ["INSERT INTO bundle_members (id, bundle_product_id, member_product_id) VALUES ('chain-bm1', 'chain-obj', 'chain-surf')"], 'bundle_members_object_parents');
    await refused('bundle product = SURFACE', ["INSERT INTO bundle_members (id, bundle_product_id, member_product_id) VALUES ('chain-bm2', 'chain-surf', 'chain-obj')"], 'bundle_members_object_parents');
    await refused('3D asset on a SURFACE', ["INSERT INTO assets_3d (id, product_id, tier, source_format, updated_at) VALUES ('chain-a1', 'chain-surf', 'TIER3_VENDOR_SCAN', 'GLB', now())"], 'assets_3d_object_parent');
    await refused('model request on a SURFACE', ["INSERT INTO model_requests (id, vendor_id, product_id, photos, updated_at) VALUES ('chain-mr1', 'chain-vendor', 'chain-surf', '[]'::jsonb, now())"], 'model_requests_object_parent');
    await refused('opening spec on a SURFACE', ["INSERT INTO product_opening_specs (product_id, opening_type, operation) VALUES ('chain-surf', 'DOOR', 'FIXED')"], 'product_opening_spec_object_only');
    // commercial shape and dimensions
    for (const [label, set] of [['stock', 'stock = 3'], ['min stock', 'min_stock = 1'], ['lead time', 'lead_time_days = 5'], ['currency', "currency = 'EUR'"], ['negative price', 'price = -1']])
      await refused(`SURFACE ${label}`, [`UPDATE products SET ${set} WHERE id = 'chain-surf'`], 'products_surface_commercial');
    await refused('SURFACE bundle', ["UPDATE products SET is_bundle = true WHERE id = 'chain-surf'"], 'products_surface_not_bundle');
    await refused('zero width', ["UPDATE products SET width = 0 WHERE id = 'chain-obj'"], 'products_dims_positive_finite');
    await refused('NaN height', ["UPDATE products SET height = 'NaN'::float8 WHERE id = 'chain-obj'"], 'products_dims_positive_finite');
    await accepted('OBJECT stock and bundle flag stay free', ["UPDATE products SET stock = 4, min_stock = 1, lead_time_days = 7, is_bundle = true WHERE id = 'chain-obj'", "UPDATE products SET is_bundle = false WHERE id = 'chain-obj'"]);
    // spec shape
    await refused('empty targets', ["UPDATE product_surface_specs SET targets = '{}' WHERE product_id = 'chain-surf'"], 'surface_spec_targets_valid');
    await refused('duplicate targets', ["UPDATE product_surface_specs SET targets = ARRAY['FLOOR','FLOOR']::\"SurfaceTarget\"[] WHERE product_id = 'chain-surf'"], 'surface_spec_targets_valid');
    await refused('NULL target', ["UPDATE product_surface_specs SET targets = ARRAY['FLOOR',NULL]::\"SurfaceTarget\"[] WHERE product_id = 'chain-surf'"], 'surface_spec_targets_valid');
    await refused('repeat size out of range', ["UPDATE product_surface_specs SET repeat_width = 0.01 WHERE product_id = 'chain-surf'"], 'surface_spec_ranges');
    await refused('coats out of range', ["UPDATE product_surface_specs SET coats = 5 WHERE product_id = 'chain-surf'"], 'surface_spec_ranges');
    await refused('paint without a colour', ["UPDATE product_surface_specs SET paint_hex = NULL WHERE product_id = 'chain-paint'"], 'surface_spec_paint_shape');
    await refused('paint without coverage', ["UPDATE product_surface_specs SET coverage_m2_per_litre = NULL WHERE product_id = 'chain-paint'"], 'surface_spec_paint_shape');
    await refused('paint with a texture map', ["UPDATE product_surface_specs SET color_map_url = 'http://x/y.jpg' WHERE product_id = 'chain-paint'"], 'surface_spec_paint_shape');
    // spec lifecycle
    await refused('spec delete while the product exists', ["DELETE FROM product_surface_specs WHERE product_id = 'chain-surf'"], 'product_surface_specs_delete_guard');
    await refused('spec moved to another product', ["UPDATE product_surface_specs SET product_id = 'chain-obj' WHERE product_id = 'chain-surf'"], 'product_surface_specs_parent_immutable');
    // content version: spec change +1, with a product column +2, no-op 0
    const version = async () => (await client.query("SELECT content_version AS v FROM products WHERE id = 'chain-surf'")).rows[0].v;
    const v0 = await version();
    await client.query("UPDATE product_surface_specs SET repeat_width = 2 WHERE product_id = 'chain-surf'");
    const v1 = await version();
    await client.query('BEGIN');
    await client.query("UPDATE product_surface_specs SET repeat_width = 3 WHERE product_id = 'chain-surf'");
    await client.query("UPDATE products SET name = 'Chain parquet 3' WHERE id = 'chain-surf'");
    await client.query('COMMIT');
    const v2 = await version();
    await client.query("UPDATE product_surface_specs SET repeat_width = 3 WHERE product_id = 'chain-surf'");
    const v3 = await version();
    if (v1 !== v0 + 1) throw new Error(`spec update bumped the content version by ${v1 - v0}, expected 1`);
    if (v2 !== v1 + 2) throw new Error(`spec + product update bumped the content version by ${v2 - v1}, expected 2`);
    if (v3 !== v2) throw new Error('a no-op spec update bumped the content version');
    count += 3;
  } finally { await client.end(); }
  record('S3 row-level contract', 'ok', `${count} cases`);
}

// ───────────────────────────────────────── S4
async function s4() {
  const shadow = await createScratch();
  const database = await createScratch();
  const dir = tempDir('chain-cfg');
  const config = writeConfig(dir, { migrations: headMigrations, database, shadow });
  const result = prisma(['migrate', 'diff', '--from-migrations', headMigrations, '--to-schema', headSchema, '--exit-code'], config);
  if (result.status === 2) throw new Error(`The migrations and schema.prisma differ:\n${result.out.slice(-2000)}`);
  if (result.status !== 0) throw new Error(`migrate diff failed:\n${result.out.slice(-1500)}`);
  record('S4 drift (migrations vs schema.prisma)', 'ok', 'no difference detected');
}

// ───────────────────────────────────────── S5
function s5(base) {
  const lines = git(['diff', '--name-status', '--no-renames', base, 'HEAD', '--', 'apps/api/prisma/migrations']).split('\n').filter(Boolean);
  const onBase = new Set(git(['ls-tree', '-d', '--name-only', base, 'apps/api/prisma/migrations/']).split('\n').filter(Boolean).map((p) => p.split('/').pop()));
  const bad = [];
  for (const line of lines) {
    const [status, path] = line.split('\t');
    const dir = path.replace('apps/api/prisma/migrations/', '').split('/')[0];
    if ((status === 'M' || status === 'D' || status === 'T') && onBase.has(dir)) bad.push(`${status} ${path}`);
  }
  if (bad.length) throw new Error(`Migrations that exist on the base were changed or removed:\n  ${bad.join('\n  ')}`);
  record('S5 base migrations immutable', 'ok', `${onBase.size} base directories untouched`);
}

// ───────────────────────────────────────── S6
/** Seeded catalogue data as comparable text rows: by slug, without ids, parent ids and timestamps; the S2/S3 fixtures are left out. */
async function catalogueRows(name) {
  const client = await connect(name);
  try {
    const { rows } = await client.query(`
      SELECT 'cat|' || c.slug || '|' || COALESCE(p.slug, '-') || '|' || (to_jsonb(c) - 'id' - 'parent_id' - 'created_at' - 'updated_at')::text AS line
        FROM categories c LEFT JOIN categories p ON p.id = c.parent_id WHERE c.id NOT LIKE 'chain-%'
      UNION ALL
      SELECT 'rule|' || c.slug || '|' || (to_jsonb(r) - 'category_id' - 'updated_at')::text
        FROM category_placement_rules r JOIN categories c ON c.id = r.category_id WHERE c.id NOT LIKE 'chain-%'
      ORDER BY 1`);
    return rows.map((r) => r.line);
  } finally { await client.end(); }
}
async function s6(freshDb, upgradedDb) {
  const fresh = await catalogueRows(freshDb);
  const upgraded = await catalogueRows(upgradedDb);
  const diff = [];
  for (const line of fresh) if (!upgraded.includes(line)) diff.push(`fresh only:    ${line.slice(0, 220)}`);
  for (const line of upgraded) if (!fresh.includes(line)) diff.push(`upgraded only: ${line.slice(0, 220)}`);
  if (diff.length) throw new Error(`categories / placement rules differ between a fresh database and an upgraded one:\n  ${diff.join('\n  ')}`);
  // The alignment migration's guard: a row at the exact M8-20 values is moved to v2, an edited one is not (rolled back afterwards).
  const align = join(headMigrations, '20261029100000_capture_rules_align_v2/migration.sql');
  if (existsSync(align)) {
    const client = await connect(upgradedDb);
    try {
      await client.query('BEGIN');
      const rule = (slug) => client.query(`SELECT r.default_anchor::text AS d, r.allowed_anchors::text[] AS a FROM category_placement_rules r JOIN categories c ON c.id = r.category_id WHERE c.slug = $1`, [slug]).then((x) => x.rows[0]);
      const v2Firin = await rule('firin');
      await client.query(`UPDATE category_placement_rules SET allowed_anchors = ARRAY['FLOOR','WALL']::"AnchorType"[] WHERE category_id = (SELECT id FROM categories WHERE slug = 'firin')`); // exact M8-20 value
      await client.query(`UPDATE category_placement_rules SET allowed_anchors = ARRAY['WALL','FLOOR']::"AnchorType"[] WHERE category_id = (SELECT id FROM categories WHERE slug = 'klima')`); // edited (not the M8-20 value)
      await client.query(readFileSync(align, 'utf8'));
      const firin = await rule('firin');
      const klima = await rule('klima');
      await client.query('ROLLBACK');
      if (JSON.stringify(firin) !== JSON.stringify(v2Firin)) throw new Error('the alignment migration did not move a row holding the M8-20 values');
      if (klima.a.join() !== 'WALL,FLOOR') throw new Error('the alignment migration changed an edited row');
    } finally { await client.query('ROLLBACK').catch(() => undefined); await client.end(); }
  }
  record('S6 data parity (fresh vs upgraded)', 'ok', `${fresh.length} categories and rules identical`);
}

// ───────────────────────────────────────── S7
// P3-0 homes backfill (20261031090000_homes, docs/tasks/mobile/P3-0-home-model.md §4.2-4.4). The migrations before it are
// deployed, rooms / designs / a template / an orphan are inserted, then the homes migration runs. S7b proves the DO $$
// assertion is fail-closed: a design on an owned template room (never in scope) must abort the whole migration.
const HOMES_MIGRATION = '20261031090000_homes';
function migrationsBefore(target) {
  const dir = tempDir('chain-pre');
  for (const name of directoriesOf(headMigrations)) {
    if (name >= target) continue;
    execFileSync('cp', ['-R', join(headMigrations, name), join(dir, name)]);
  }
  execFileSync('cp', [join(headMigrations, 'migration_lock.toml'), join(dir, 'migration_lock.toml')]);
  return dir;
}
const ROOM_SQL = (id, userId, { template = false, deleted = false } = {}) =>
  `INSERT INTO rooms (id, user_id, name, source, is_template, template_key, floor_polygon, ceiling_height, document, created_at, updated_at, deleted_at)
   VALUES ('${id}', ${userId ? `'${userId}'` : 'NULL'}, '${id}', 'CONFIGURATOR_RECT', ${template}, ${template ? `'${id}'` : 'NULL'},
           '[[0,0],[4,0],[4,3],[0,3]]'::jsonb, 2.7, '{}'::jsonb, '2026-01-02T03:04:05Z', '2026-02-03T04:05:06Z', ${deleted ? "'2026-03-04T05:06:07Z'" : 'NULL'})`;
const DESIGN_SQL = (id, userId, roomId) =>
  `INSERT INTO designs (id, user_id, room_id, name, scene, updated_at) VALUES ('${id}', '${userId}', '${roomId}', '${id}', '{}'::jsonb, now())`;
const USER_SQL = (id) =>
  `INSERT INTO users (id, email, password_hash, name, updated_at) VALUES ('${id}', '${id}@chain.local', 'x', '${id}', now())`;

async function s7() {
  if (!directoriesOf(headMigrations).includes(HOMES_MIGRATION)) { record('S7 homes backfill', 'skip', 'no homes migration'); return; }
  const pre = migrationsBefore(HOMES_MIGRATION);
  const name = await createScratch();
  deploy(name, pre);
  const client = await connect(name);
  try {
    for (const sql of [
      USER_SQL('chain-hu1'), USER_SQL('chain-hu2'),
      ROOM_SQL('chain-hr1', 'chain-hu1'), ROOM_SQL('chain-hr2', 'chain-hu1'),
      ROOM_SQL('chain-hr3', 'chain-hu2', { deleted: true }),
      ROOM_SQL('chain-htpl', null, { template: true }),
      ROOM_SQL('chain-horphan', null),
      DESIGN_SQL('chain-hd1', 'chain-hu1', 'chain-hr1'), DESIGN_SQL('chain-hd2', 'chain-hu1', 'chain-hr1'),
      DESIGN_SQL('chain-hd3', 'chain-hu2', 'chain-hr3'), DESIGN_SQL('chain-hd4', 'chain-hu2', 'chain-horphan'),
    ]) await client.query(sql);
  } finally { await client.end(); }
  deploy(name, headMigrations);
  const after = await connect(name);
  try {
    const q = async (sql) => (await after.query(sql)).rows;
    const homes = await q(`SELECT id, user_id, name, created_at, updated_at, deleted_at FROM homes ORDER BY id`);
    const ids = homes.map((h) => h.id).join(',');
    if (ids !== 'chain-hr1,chain-hr2,chain-hr3') throw new Error(`homes ${ids}, expected one per owned non-template room (ids reuse rooms.id)`);
    if (homes.some((h) => h.name !== null) || homes[0].user_id !== 'chain-hu1' || homes[2].user_id !== 'chain-hu2') throw new Error(`home owners/names ${JSON.stringify(homes)}`);
    // Timestamps are copied from the room (compared in SQL: the columns have no time zone).
    const copied = (await q(`SELECT count(*)::int AS n FROM homes h JOIN rooms r ON r.id = h.id
      WHERE h.created_at = r.created_at AND h.updated_at = r.updated_at AND h.deleted_at IS NOT DISTINCT FROM r.deleted_at`))[0].n;
    if (copied !== 3) throw new Error(`${copied}/3 homes copy created_at/updated_at/deleted_at from their room`);
    if (homes[0].deleted_at !== null || homes[2].deleted_at === null) throw new Error('deleted_at was not copied from the room');
    const levels = await q(`SELECT id, home_id, name, sort_order, elevation FROM home_levels ORDER BY id`);
    if (levels.length !== 3 || levels.some((l) => l.id !== l.home_id || l.name !== 'Zemin kat' || l.sort_order !== 0 || l.elevation !== 0))
      throw new Error(`levels ${JSON.stringify(levels)}`);
    const spaces = await q(`SELECT id, home_id, level_id, room_id, kind::text AS kind, room_type, x, z, rotation_y, elevation FROM home_spaces ORDER BY id`);
    if (spaces.length !== 3 || spaces.some((s) => s.id !== s.room_id || s.home_id !== s.room_id || s.level_id !== s.room_id || s.kind !== 'ROOM' || s.room_type !== null || s.x !== 0 || s.z !== 0 || s.rotation_y !== 0 || s.elevation !== 0))
      throw new Error(`spaces ${JSON.stringify(spaces)}`);
    const designs = Object.fromEntries((await q(`SELECT id, home_id FROM designs WHERE id LIKE 'chain-hd%'`)).map((d) => [d.id, d.home_id]));
    const want = { 'chain-hd1': 'chain-hr1', 'chain-hd2': 'chain-hr1', 'chain-hd3': 'chain-hr3', 'chain-hd4': null };
    for (const [id, home] of Object.entries(want)) if (designs[id] !== home) throw new Error(`design ${id} has home_id ${designs[id]}, expected ${home}`);
    const orphans = (await q(`SELECT count(*)::int AS n FROM rooms WHERE user_id IS NULL AND is_template = false`))[0].n;
    // NoAction level FK: a user hard delete still cascades through homes, levels and spaces.
    await after.query(`DELETE FROM users WHERE id = 'chain-hu1'`);
    const left = (await q(`SELECT (SELECT count(*) FROM homes WHERE user_id = 'chain-hu1')::int + (SELECT count(*) FROM home_levels WHERE home_id IN ('chain-hr1','chain-hr2'))::int + (SELECT count(*) FROM home_spaces WHERE home_id IN ('chain-hr1','chain-hr2'))::int AS n`))[0].n;
    if (left !== 0) throw new Error(`${left} home rows survived a user hard delete`);
    record('S7 homes backfill', 'ok', `3 homes/levels/spaces, template and ${orphans} orphan room(s) skipped, design home_id set, user cascade clean`);
  } finally { await after.end(); }

  // S7b: fail-closed assertion.
  const name2 = await createScratch();
  deploy(name2, pre);
  const c2 = await connect(name2);
  try {
    for (const sql of [USER_SQL('chain-hu3'), ROOM_SQL('chain-htpl2', 'chain-hu3', { template: true }), DESIGN_SQL('chain-hd5', 'chain-hu3', 'chain-htpl2')]) await c2.query(sql);
  } finally { await c2.end(); }
  const cfgDir = tempDir('chain-cfg');
  const result = prisma(['migrate', 'deploy'], writeConfig(cfgDir, { migrations: headMigrations, database: name2 }));
  if (result.status === 0) throw new Error('the homes migration accepted a design it could not link');
  if (!/homes backfill: 1 design\(s\) of owned rooms have no home_id/.test(result.out)) throw new Error(`the homes migration failed for another reason:\n${result.out.slice(-1000)}`);
  const c3 = await connect(name2);
  try {
    const exists = (await c3.query(`SELECT to_regclass('public.homes') AS r`)).rows[0].r;
    if (exists) throw new Error('the aborted homes migration left its tables behind');
  } finally { await c3.end(); }
  record('S7b homes backfill assertion fail-closed', 'ok', 'unlinkable design aborted the migration, nothing applied');
}

// ───────────────────────────────────────── S8
// P3-2a multi-room capture (20261031100000_home_capture, docs/tasks/mobile/P3-2-multi-room-capture.md §5.4).
const HOME_CAPTURE_MIGRATION = '20261031100000_home_capture';
async function s8() {
  if (!directoriesOf(headMigrations).includes(HOME_CAPTURE_MIGRATION)) { record('S8 home capture columns', 'skip', 'no home capture migration'); return; }
  const pre = migrationsBefore(HOME_CAPTURE_MIGRATION);
  const name = await createScratch();
  deploy(name, pre);
  const client = await connect(name);
  try {
    for (const sql of [
      USER_SQL('chain-cu1'),
      ROOM_SQL('chain-cr1', 'chain-cu1'), ROOM_SQL('chain-cr2', 'chain-cu1'),
      `INSERT INTO homes (id, user_id, updated_at) VALUES ('chain-ch1', 'chain-cu1', now())`,
      `INSERT INTO home_levels (id, home_id, name, sort_order, elevation, updated_at) VALUES ('chain-cl1', 'chain-ch1', 'Zemin kat', 0, 0, now())`,
      `INSERT INTO home_spaces (id, home_id, level_id, room_id, updated_at) VALUES ('chain-cs1', 'chain-ch1', 'chain-cl1', 'chain-cr1', now()), ('chain-cs2', 'chain-ch1', 'chain-cl1', 'chain-cr2', now())`,
      `INSERT INTO home_connections (id, home_id, kind, space_a_id, space_b_id, opening_a_id, opening_b_id, updated_at) VALUES ('chain-cc1', 'chain-ch1', 'DOOR', 'chain-cs1', 'chain-cs2', 'o1', 'o2', now())`,
    ]) await client.query(sql);
  } finally { await client.end(); }
  deploy(name, headMigrations);
  assertStatusClean(name, headMigrations);
  const after = await connect(name);
  try {
    const q = async (sql) => (await after.query(sql)).rows;
    const conn = (await q(`SELECT source::text AS source FROM home_connections WHERE id = 'chain-cc1'`))[0];
    if (conn.source !== 'USER') throw new Error(`existing connection has source ${conn.source}, expected USER`);
    const level = (await q(`SELECT capture_managed FROM home_levels WHERE id = 'chain-cl1'`))[0];
    if (level.capture_managed !== false) throw new Error('existing level became capture-managed');
    const spaces = await q(`SELECT capture_key, capture_managed, capture_anchor_x, capture_anchor_z FROM home_spaces ORDER BY id`);
    if (spaces.length !== 2 || spaces.some((r) => r.capture_key !== null || r.capture_managed !== false || r.capture_anchor_x !== 0 || r.capture_anchor_z !== 0))
      throw new Error(`existing spaces ${JSON.stringify(spaces)}`);
    const key = '6f9619ff-8b86-4d11-b42d-00c04fc964ff';
    await after.query(`UPDATE home_spaces SET capture_key = '${key}' WHERE id = 'chain-cs1'`);
    let refused = false;
    try { await after.query(`UPDATE home_spaces SET capture_key = '${key}' WHERE id = 'chain-cs2'`); } catch (error) {
      if (error.code !== '23505' || !/home_spaces_capture_key_key/.test(error.message)) throw error;
      refused = true;
    }
    if (!refused) throw new Error('a duplicate capture_key was accepted');
    let notUuid = false;
    try { await after.query(`UPDATE home_spaces SET capture_key = 'not-a-uuid' WHERE id = 'chain-cs2'`); } catch (error) {
      if (error.code !== '22P02') throw error;
      notUuid = true;
    }
    if (!notUuid) throw new Error('a non-UUID capture_key was accepted');
    const enumValues = (await q(`SELECT string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) AS v FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'ConnectionSource'`))[0].v;
    if (enumValues !== 'USER,CAPTURE') throw new Error(`ConnectionSource is ${enumValues}`);
    record('S8 home capture columns', 'ok', 'old rows USER / not capture-managed / NULL key, NULLs coexist, duplicate and non-UUID keys refused, status clean');
  } finally { await after.end(); }
}

(async () => {
  const base = resolveBase();
  let failed = false;
  const run = async (label, fn) => {
    try { return await fn(); } catch (error) {
      failed = true;
      record(label, 'fail', String(error.message || error).split('\n')[0]);
      console.error(error.message || error);
      return undefined;
    }
  };
  const s1Db = await run('S1 empty -> head (migrate deploy)', s1);
  if (s1Db) await run('S3 row-level contract', () => s3(s1Db));
  const s2Db = base ? await run('S2 base -> head (live path)', () => s2(base)) : undefined;
  if (!base) record('S2 base -> head (live path)', 'skip', 'no base ref (set CHAIN_BASE_REF)');
  if (s1Db && s2Db) await run('S6 data parity (fresh vs upgraded)', () => s6(s1Db, s2Db));
  if (base) await run('S2b fail-closed on a violating base row', () => s2b(base));
  await run('S4 drift (migrations vs schema.prisma)', s4);
  await run('S7 homes backfill', s7);
  await run('S8 home capture columns', s8);
  if (base) await run('S5 base migrations immutable', () => s5(base));
  else record('S5 base migrations immutable', 'skip', 'no base ref (set CHAIN_BASE_REF)');
  for (const name of created.reverse()) await dropScratch(name).catch((error) => console.error(`could not drop ${name}: ${error.message}`));
  for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
  if (failed) process.exit(1);
})().catch(async (error) => {
  console.error(error);
  for (const name of created.reverse()) await dropScratch(name).catch(() => undefined);
  process.exit(1);
});
