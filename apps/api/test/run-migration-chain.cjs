#!/usr/bin/env node
'use strict';
/**
 * Migration chain checks (CV2-03r, CI step "Migration chain"). Builds disposable `chain_<hex>` databases on the local
 * Postgres server, runs the real `prisma migrate deploy` against them and always drops them again. It never touches a
 * named database: the connection in DATABASE_URL only supplies host, port and credentials, and the maintenance database
 * `postgres` is used to create and drop the scratch databases.
 *
 *   pnpm --filter @keyif/api test:migration-chain                 # base = CHAIN_BASE_REF or origin/main (common ancestor on manual GitHub runs)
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
 *  S3 row-level contract on the S1 database (own head-schema fixture test/fixtures/chain-head.sql): every DB guard users can reach is exercised (CV2-16c1: the
 *     renoda-blender key shape on a BULK_OBJECT batch; CV2-16b1a: the
 *     catalog_source_products source/key CHECKs and the catalog_source_textures CHECKs; kind immutability, spec
 *     consistency at commit, object-only associations, commercial shape, dimensions, targets, paint, delete guard,
 *     content version), including an autocommit SURFACE insert, which must be refused.
 *     MOD-1b: the modular system, revision and mapping guards of 20261104140000 (s3ModularSystems); MOD-9a: the STORAGE kind of
 *     20261114120000 (accepted, WARDROBE still refused, kind immutable).
 *  S4 drift: `prisma migrate diff --from-migrations ... --to-schema ... --exit-code` through a shadow database
 *     (`datasource.shadowDatabaseUrl` of a CI-only config; Prisma 7 has no --shadow-database-url flag). It cannot see
 *     CHECKs or triggers, so it complements S3.
 *  S5 immutability: no migration directory that exists on the base was modified or deleted.
 *  S6 data parity: the S1 database (empty -> head) and the S2 database (base -> head) hold identical `categories` and
 *     `category_placement_rules` rows (compared by slug, without ids and timestamps). A migration that seeds data and sorts before
 *     other seeding migrations would otherwise leave fresh and upgraded databases with different rules. It also proves that the
 *     alignment migration 20261029100000_capture_rules_align_v2 moves only rows that still hold the exact M8-20 values.
 *
 *     CV3-09f: the second reserved leaf `dolap-modulu` and the line-kind aware template category rule (s3StorageLeaf).
 *
 *     CV2-24 4c: the drape/fold columns and CHECKs of 20261114120000 (s3AssetDrape).
 *  S7 P3-0 homes backfill: migrations before 20261111090000_homes, then rooms/designs/a template/an orphan, then the homes
 *     migration; checks the one-room homes (ids reuse rooms.id), design home_id, skipped template/orphan and the user
 *     cascade. S7b: an unlinkable design (owned template room) must make the DO $$ assertion abort the whole migration.
 *  S9 P7 vendor application plan: migrations before 20261201180000, a bootstrapped plan set and four vendors on vendor_free,
 *     then head; the vendors keep their plan and active listings, the VENDOR default moves to the hidden zero-listing plan.
 *  S8 P3-2a home capture: migrations before 20261111090100_home_capture, then a home with two spaces and a USER-era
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
  const explicit = (input.CHAIN_BASE_REF || '').trim();
  if (!explicit && input.GITHUB_EVENT_NAME === 'workflow_dispatch') {
    // A private CI mirror can stage unrelated work on main while testing this branch.
    // A manual run validates the upgrade from their common ancestor.
    return git(['merge-base', 'HEAD', 'refs/remotes/origin/main']).trim();
  }
  const wanted = explicit || 'origin/main';
  if (/^0+$/.test(wanted)) return null;
  try { return git(['rev-parse', '--verify', '--quiet', `${wanted}^{commit}`]).trim(); } catch { return null; }
}

/** The enum labels of RoomType in storage order (appended values sort last; CV2-22 M1 adds five after RETAIL). */
async function roomTypeLabels(client) {
  const { rows } = await client.query(`SELECT e.enumlabel AS label FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'RoomType' ORDER BY e.enumsortorder`);
  return rows.map((r) => r.label);
}
/** The labels `schema.prisma` declares for RoomType, in order (S4 compares the migrated enum with it too; this names the order). */
function schemaRoomTypeLabels() {
  const body = /enum RoomType \{([^}]*)\}/.exec(readFileSync(headSchema, 'utf8'));
  if (!body) throw new Error('enum RoomType not found in schema.prisma');
  return body[1].split('\n').map((l) => l.trim()).filter(Boolean);
}


/** CV2-22 M2/M3 (W0b): catalogue counts the S1 / S2 databases are compared by (base + delta, never absolute). */
async function catalogueCounts(client) {
  const one = async (text) => (await client.query(text)).rows[0].n;
  return {
    categories: await one(`SELECT count(*)::int AS n FROM categories WHERE id NOT LIKE 'chain-%'`),
    rules: await one(`SELECT count(*)::int AS n FROM category_placement_rules r JOIN categories c ON c.id = r.category_id WHERE c.id NOT LIKE 'chain-%'`),
    roots: await one(`SELECT count(*)::int AS n FROM categories WHERE parent_id IS NULL AND id NOT LIKE 'chain-%'`),
    dekorasyonChildren: await one(`SELECT count(*)::int AS n FROM categories WHERE parent_id = (SELECT id FROM categories WHERE slug = 'dekorasyon')`),
  };
}
/** The frozen CV2-22 shape on one database: 28 categories under their parents at the frozen depth, 20 rules, the widened pair, depth <= 2, no empty group. */
async function assertCv222Shape(client, where) {
  const frozen = JSON.parse(readFileSync(join(apiRoot, 'prisma/seed/catalog-cv222-tree-v1.json'), 'utf8')).categories;
  const widening = JSON.parse(readFileSync(join(apiRoot, 'prisma/seed/catalog-cv222-widening-v1.json'), 'utf8')).rows;
  const { rows } = await client.query(`SELECT c.slug, p.slug AS parent, c.depth FROM categories c LEFT JOIN categories p ON p.id = c.parent_id WHERE c.slug = ANY($1::text[])`, [frozen.map((c) => c.slug)]);
  const parentOf = new Map(frozen.map((c) => [c.slug, c.parentSlug]));
  const depthOf = (slug) => { const p = parentOf.get(slug); return p === null ? 0 : parentOf.has(p) ? depthOf(p) + 1 : 1; };
  for (const c of frozen) {
    const row = rows.find((r) => r.slug === c.slug);
    if (!row) throw new Error(`${where}: frozen category ${c.slug} missing`);
    if (row.parent !== c.parentSlug || row.depth !== depthOf(c.slug)) throw new Error(`${where}: ${c.slug} under ${row.parent} at depth ${row.depth}`);
  }
  const rules = (await client.query(`SELECT count(*)::int AS n FROM category_placement_rules r JOIN categories c ON c.id = r.category_id WHERE c.slug = ANY($1::text[])`, [frozen.filter((c) => c.leaf).map((c) => c.slug)])).rows[0].n;
  if (rules !== 20) throw new Error(`${where}: ${rules} of 20 CV2-22 rules`);
  const ruled = (await client.query(`SELECT c.slug FROM categories c JOIN category_placement_rules r ON r.category_id = c.id WHERE c.slug = ANY($1::text[])`, [frozen.filter((c) => !c.leaf).map((c) => c.slug)])).rows;
  if (ruled.length) throw new Error(`${where}: a root or group has a placement rule: ${ruled.map((r) => r.slug).join(', ')}`);
  const groups = frozen.filter((c) => !c.leaf).map((c) => c.slug);
  const empty = (await client.query(`SELECT c.slug FROM categories c WHERE c.slug = ANY($1::text[]) AND NOT EXISTS (SELECT 1 FROM categories ch WHERE ch.parent_id = c.id)`, [groups])).rows;
  if (empty.length) throw new Error(`${where}: group or root without children: ${empty.map((r) => r.slug).join(', ')}`);
  const deep = (await client.query('SELECT count(*)::int AS n FROM categories WHERE depth > 2')).rows[0].n;
  if (deep) throw new Error(`${where}: ${deep} categories deeper than 2`);
  for (const w of widening) {
    const r = (await client.query(`SELECT r.default_anchor::text AS d, r.allowed_anchors::text[] AS a FROM category_placement_rules r JOIN categories c ON c.id = r.category_id WHERE c.slug = $1`, [w.slug])).rows[0];
    if (!r || r.d !== w.pre.default || JSON.stringify(r.a) !== JSON.stringify([...w.pre.allowed, w.append])) throw new Error(`${where}: widened rule of ${w.slug} is ${JSON.stringify(r)}`);
  }
  return frozen.length;
}

// ───────────────────────────────────────── S1
async function s1() {
  let shape;
  const name = await createScratch();
  deploy(name, headMigrations);
  const client = await connect(name);
  try {
    const { rows } = await client.query('SELECT count(*)::int AS n FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL');
    const dirs = directoriesOf(headMigrations);
    if (rows[0].n !== dirs.length) throw new Error(`${rows[0].n} migrations applied, ${dirs.length} directories`);
    // CV2-22 M1: RoomType holds the schema labels in order (13 base labels, then the five appended after RETAIL).
    const labels = await roomTypeLabels(client);
    if (JSON.stringify(labels) !== JSON.stringify(schemaRoomTypeLabels())) throw new Error(`RoomType labels differ from schema.prisma: ${labels.join(',')}`);
    // CV2-22 M2/M3 (W0b): the 28 frozen categories, their 20 rules and the two widened rules exist on a fresh chain.
    shape = await assertCv222Shape(client, 'S1');
  } finally { await client.end(); }
  assertStatusClean(name, headMigrations);
  record('S1 empty -> head (migrate deploy)', 'ok', `${directoriesOf(headMigrations).length} migrations, RoomType ${schemaRoomTypeLabels().length} labels in schema order, ${shape} CV2-22 categories`);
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
  let baseRoomTypes;
  let baseCounts;
  const baseCols = {};
  try {
    baseRoomTypes = await roomTypeLabels(client);
    await client.query(readFileSync(join(__dirname, 'fixtures/chain-base.sql'), 'utf8'));
    baseCounts = await catalogueCounts(client);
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
    // The base labels keep their order and position; head only appends (CV2-22 M1: 13 -> 18).
    const headRoomTypes = await roomTypeLabels(after);
    if (JSON.stringify(headRoomTypes.slice(0, baseRoomTypes.length)) !== JSON.stringify(baseRoomTypes)) throw new Error(`RoomType base labels moved: ${baseRoomTypes.join(',')} -> ${headRoomTypes.join(',')}`);
    if (JSON.stringify(headRoomTypes) !== JSON.stringify(schemaRoomTypeLabels())) throw new Error(`RoomType labels differ from schema.prisma after the head deploy: ${headRoomTypes.join(',')}`);
    // CV2-22 M2/M3 (W0b), base + delta: when the base does not carry them yet, +28 categories, +20 rules, +2 roots, +4 children under dekorasyon.
    const baseHasCv222 = existsSync(join(baseMigrations, '20261110120100_catalog_cv222_tree'));
    const headCounts = await catalogueCounts(after);
    const baseHasStorageLeaf = existsSync(join(baseMigrations, '20261204120100_cv3_storage_module_leaf'));
    // CV3-09f: the `dolap-modulu` leaf and its placement rule: +1 category and +1 rule when the base does not carry the migration.
    const delta = (baseHasCv222 ? [0, 0, 0, 0] : [28, 20, 2, 4]).map((n, i) => n + (baseHasStorageLeaf || i > 1 ? 0 : 1));
    const gotDelta = [headCounts.categories - baseCounts.categories, headCounts.rules - baseCounts.rules, headCounts.roots - baseCounts.roots, headCounts.dekorasyonChildren - baseCounts.dekorasyonChildren];
    if (JSON.stringify(gotDelta) !== JSON.stringify(delta)) throw new Error(`categories / rules / roots / dekorasyon children changed by ${gotDelta.join('/')} across the base -> head deploy, expected ${delta.join('/')}`);
    await assertCv222Shape(after, 'S2');
    const history = (await after.query('SELECT count(*)::int AS n FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL')).rows[0].n;
    if (history !== directoriesOf(headMigrations).length) throw new Error(`${history} applied migrations after the head deploy`);
  } finally { await after.end(); }
  assertStatusClean(name, headMigrations);
  record('S2 base -> head (live path)', 'ok', `base ${base.slice(0, 9)}, ${directoriesOf(baseMigrations).length} -> ${directoriesOf(headMigrations).length} migrations, fixtures unchanged, RoomType ${baseRoomTypes.length} -> ${schemaRoomTypeLabels().length} labels`);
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
    // CV2-16d0a: the five opening-spec columns (chain-door is a DOOR / SINGLE_LEAF OBJECT; every row below rolls back on refusal)
    const OSET = (set) => `UPDATE product_opening_specs SET ${set} WHERE product_id = 'chain-door'`;
    await refused('clear width 0', [OSET('clear_width = 0')], 'opening_spec_ranges');
    await refused('clear height negative', [OSET('clear_height = -1')], 'opening_spec_ranges');
    await refused('sill negative', [OSET("opening_type = 'WINDOW', sill_height = -0.1")], 'opening_spec_ranges');
    await refused('DOOR with a sill', [OSET('sill_height = 0.9')], 'opening_spec_door_sill');
    await refused('slide depth on SINGLE_LEAF', [OSET('slide_depth = 0.1')], 'opening_spec_sliding_only');
    await refused('stack hint on SINGLE_LEAF', [OSET("stack_hint = 'LEFT'")], 'opening_spec_sliding_only');
    await refused('SLIDING slide depth over 0.30', [OSET('operation = \'SLIDING\', slide_depth = 0.31')], 'opening_spec_ranges');
    await refused('SLIDING slide depth 0', [OSET('operation = \'SLIDING\', slide_depth = 0')], 'opening_spec_ranges');
    await refused('SLIDING stack hint outside LEFT/RIGHT', [OSET("operation = 'SLIDING', stack_hint = 'UP'")], 'opening_spec_stack_hint');
    await accepted('DOOR sill 0 with clear size', [OSET('sill_height = 0, clear_width = 0.9, clear_height = 2.1')]);
    await accepted('SLIDING with depth and stack hint', [OSET("operation = 'SLIDING', slide_depth = 0.12, stack_hint = 'RIGHT'")]);
    await refused('back to SINGLE_LEAF keeping the slide columns', [OSET("operation = 'SINGLE_LEAF'")], 'opening_spec_sliding_only');
    await accepted('back to SINGLE_LEAF clearing them', [OSET("operation = 'SINGLE_LEAF', slide_depth = NULL, stack_hint = NULL")]);
    // CV2-16g1b-1a-i: slide_mode (nullable enum, SLIDING only, SURFACE needs the hole size); the content-touch trigger watches it.
    await refused('slide mode on SINGLE_LEAF', [OSET("slide_mode = 'POCKET'")], 'opening_spec_slide_mode_sliding_only');
    await refused('slide mode outside the enum', [OSET("operation = 'SLIDING', slide_depth = 0.1, slide_mode = 'BARN'")], 'invalid input value for enum');
    await refused('SURFACE without a clear width', [OSET("operation = 'SLIDING', slide_depth = 0.1, slide_mode = 'SURFACE', clear_width = NULL")], 'opening_spec_surface_hole');
    await refused('SURFACE without a clear height', [OSET("operation = 'SLIDING', slide_depth = 0.1, slide_mode = 'SURFACE', clear_height = NULL")], 'opening_spec_surface_hole');
    await refused('clearing the hole of a SURFACE row', [OSET("operation = 'SLIDING', slide_depth = 0.1, slide_mode = 'SURFACE'"), OSET('clear_width = NULL')], 'opening_spec_surface_hole');
    await accepted('SURFACE with a hole', [OSET("operation = 'SLIDING', slide_depth = 0.1, stack_hint = 'LEFT', slide_mode = 'SURFACE', clear_width = 0.9, clear_height = 2.1")]);
    {
      const dv = async () => (await client.query("SELECT content_version AS v FROM products WHERE id = 'chain-door'")).rows[0].v;
      const m0 = await dv();
      await client.query(OSET("slide_mode = 'IN_FRAME'"));
      const m1 = await dv();
      await client.query(OSET("slide_mode = 'IN_FRAME'"));
      const m2 = await dv();
      if (m1 !== m0 + 1) throw new Error(`a slide_mode change bumped the content version by ${m1 - m0}, expected 1`);
      if (m2 !== m1) throw new Error('a no-op slide_mode update bumped the content version');
      count += 2;
    }
    await accepted('POCKET and IN_FRAME need no hole', [OSET("slide_mode = 'POCKET', clear_width = NULL, clear_height = NULL")]);
    await accepted('back to SINGLE_LEAF clearing the slide columns and the mode', [OSET("operation = 'SINGLE_LEAF', slide_depth = NULL, stack_hint = NULL, slide_mode = NULL, clear_width = 0.9, clear_height = 2.1")]);
    await accepted('WINDOW row with a sill (no door rule)', ["UPDATE product_opening_specs SET opening_type = 'WINDOW', sill_height = 0.9 WHERE product_id = 'chain-door'", OSET("opening_type = 'DOOR', sill_height = 0")]);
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
    // CV2-16b1a M4: catalog_source_products sources and key shapes (each statement in its own rolled-back or committed transaction).
    const BATCH = "INSERT INTO catalog_import_batches (id, kind, status, profile, tool_commit, plan_sha256, upload_plan_sha256, manifests_sha256, registry_sha256, report_sha256, selection_sha256, counts) VALUES ('chain-batch', 'BULK_SURFACE', 'APPLIED', 'scratch', 'abc1234', repeat('a',64), repeat('a',64), repeat('a',64), repeat('a',64), repeat('a',64), repeat('a',64), '{}') ON CONFLICT (id) DO NOTHING";
    const SOURCE = (source, key) => `INSERT INTO catalog_source_products (id, batch_id, source, product_key, product_id) VALUES ('chain-sp', 'chain-batch', '${source}', '${key}', 'chain-paint')`;
    await refused('unknown source', [BATCH, SOURCE('unknown', 'unknown:x')], 'catalog_source_products_');
    await refused('abo key without family', [BATCH, SOURCE('abo', 'abo:abc')], 'catalog_source_products_key_check');
    await refused('surface key in the family shape', [BATCH, SOURCE('renoda-paint', `renoda-paint:family:${'a'.repeat(32)}`)], 'catalog_source_products_key_check');
    await refused('record_sha256 not hex', [BATCH, `${SOURCE('renoda-paint', 'renoda-paint:x').replace('product_id)', 'product_id, record_sha256)').replace("'chain-paint')", "'chain-paint', 'nothex')")}`], 'catalog_source_products_record_sha256_check');
    await refused('batch kind outside the union', ["INSERT INTO catalog_import_batches (id, kind, status, profile, tool_commit, plan_sha256, upload_plan_sha256, manifests_sha256, registry_sha256, report_sha256, selection_sha256, counts) VALUES ('chain-b2', 'BULK_OTHER', 'APPLIED', 'scratch', 'abc1234', repeat('a',64), repeat('a',64), repeat('a',64), repeat('a',64), repeat('a',64), repeat('a',64), '{}')"], 'catalog_import_batches_kind_check');
    await accepted('renoda-paint:x on a BULK_SURFACE batch', [BATCH, SOURCE('renoda-paint', 'renoda-paint:x')]);
    await refused('shared texture with an object key', ["INSERT INTO catalog_source_textures (id, batch_id, source_product_id, slot, shared, sha256, object_key, source, asset_id, licence_id, licence_url, author, source_url, changes) VALUES ('chain-t1', 'chain-batch', 'chain-sp', 'normal', true, repeat('a',64), 'k', 'ambientcg', 'x', 'CC0-1.0', 'u', 'a', 'u', 'c')"], 'catalog_source_textures_shared_check');
    await refused('thumbnail without its image', ["INSERT INTO catalog_source_textures (id, batch_id, source_product_id, slot, shared, sha256, object_key, source, asset_id, licence_id, licence_url, author, source_url, changes) VALUES ('chain-t2', 'chain-batch', 'chain-sp', 'thumbnail', false, repeat('a',64), 'k', 'renoda-paint', 'x', 'LicenseRef-Renoda', 'u', 'a', 'u', 'c')"], 'catalog_source_textures_thumbnail_check');
    await accepted('shared normal map row', ["INSERT INTO catalog_source_textures (id, batch_id, source_product_id, slot, shared, sha256, source, asset_id, licence_id, licence_url, author, source_url, changes) VALUES ('chain-t3', 'chain-batch', 'chain-sp', 'normal', true, repeat('a',64), 'ambientcg', 'x', 'CC0-1.0', 'u', 'a', 'u', 'c')"]);
    await refused('second normal map row', ["INSERT INTO catalog_source_textures (id, batch_id, source_product_id, slot, shared, sha256, source, asset_id, licence_id, licence_url, author, source_url, changes) VALUES ('chain-t4', 'chain-batch', 'chain-sp', 'normal', true, repeat('b',64), 'ambientcg', 'x', 'CC0-1.0', 'u', 'a', 'u', 'c')"], 'catalog_source_textures_slot_key');
    // CV2-16c1 M5: renoda-blender object keys on a BULK_OBJECT batch. Each case brings its own OBJECT product (catalog_source_products.product_id
    // is unique and chain-paint is still bound to the M4 row chain-sp at this point); refused cases roll everything back, the accepted ones
    // remove their own rows in the same transaction.
    const OBATCH = "INSERT INTO catalog_import_batches (id, kind, status, profile, tool_commit, plan_sha256, upload_plan_sha256, manifests_sha256, registry_sha256, report_sha256, selection_sha256, counts) VALUES ('chain-obatch', 'BULK_OBJECT', 'APPLIED', 'scratch', 'abc1234', repeat('a',64), repeat('a',64), repeat('a',64), repeat('a',64), repeat('a',64), repeat('a',64), '{}') ON CONFLICT (id) DO NOTHING";
    const OSOURCE = (key, pid) => `INSERT INTO catalog_source_products (id, batch_id, source, product_key, product_id) VALUES ('chain-osp-${pid}', 'chain-obatch', 'renoda-blender', '${key}', '${pid}')`;
    const OCLEAN = (pid) => [`DELETE FROM catalog_source_products WHERE id = 'chain-osp-${pid}'`, `DELETE FROM products WHERE id = '${pid}'`];
    await refused('renoda-blender key in the family shape', [OBATCH, PRODUCT('chain-spot-a', 'OBJECT'), OSOURCE(`renoda-blender:family:${'a'.repeat(32)}`, 'chain-spot-a')], 'catalog_source_products_key_check');
    await refused('renoda-blender key with an upper-case id', [OBATCH, PRODUCT('chain-spot-b', 'OBJECT'), OSOURCE('renoda-blender:Spot', 'chain-spot-b')], 'catalog_source_products_key_check');
    await accepted('renoda-blender:x on a BULK_OBJECT batch', [OBATCH, PRODUCT('chain-spot-c', 'OBJECT'), OSOURCE('renoda-blender:x', 'chain-spot-c'), ...OCLEAN('chain-spot-c')]);
    // CV2-16c1 rev 5 (folded into M5): catalog_source_families accepts renoda-blender (a size family on its anchor's source product), refuses
    // another non-ABO source.
    const FAMILY = (id, source, key, pid) => [
      `INSERT INTO product_families (id, vendor_id) VALUES ('chain-fam-${id}', 'chain-vendor')`,
      `INSERT INTO catalog_source_families (id, batch_id, source, product_key, family_id, anchor_product_id) VALUES ('chain-sf-${id}', 'chain-obatch', '${source}', '${key}', 'chain-fam-${id}', '${pid}')`,
    ];
    await accepted('renoda-blender size family on its anchor', [
      OBATCH,
      PRODUCT('chain-spot-d', 'OBJECT'),
      OSOURCE('renoda-blender:spot-d', 'chain-spot-d'),
      ...FAMILY('d', 'renoda-blender', 'renoda-blender:spot-d', 'chain-spot-d'),
      "DELETE FROM catalog_source_families WHERE id = 'chain-sf-d'",
      "DELETE FROM product_families WHERE id = 'chain-fam-d'",
      ...OCLEAN('chain-spot-d'),
    ]);
    await refused('size family of a surface source', [OBATCH, PRODUCT('chain-spot-e', 'OBJECT'), OSOURCE('renoda-blender:spot-e', 'chain-spot-e'), ...FAMILY('e', 'renoda-paint', 'renoda-blender:spot-e', 'chain-spot-e')], 'catalog_source_families_source_check');
    // CV2-16g1a (20261108120000): catalog_source_families also accepts renoda-fixture (the door size families, on their anchor's source
    // product); every other source is still refused, and the CHECK keeps its name and its single {source} conkey.
    const FKEY = `renoda-fixture:family:${'b'.repeat(32)}`;
    const FSOURCE = (pid) => `INSERT INTO catalog_source_products (id, batch_id, source, product_key, product_id) VALUES ('chain-osp-${pid}', 'chain-obatch', 'renoda-fixture', '${FKEY}', '${pid}')`;
    await accepted('renoda-fixture size family on its anchor', [
      OBATCH,
      PRODUCT('chain-door-f', 'OBJECT'),
      FSOURCE('chain-door-f'),
      ...FAMILY('f', 'renoda-fixture', FKEY, 'chain-door-f'),
      "DELETE FROM catalog_source_families WHERE id = 'chain-sf-f'",
      "DELETE FROM product_families WHERE id = 'chain-fam-f'",
      ...OCLEAN('chain-door-f'),
    ]);
    await refused('size family of an ambientcg source', [OBATCH, PRODUCT('chain-door-g', 'OBJECT'), FSOURCE('chain-door-g'), ...FAMILY('g', 'ambientcg', FKEY, 'chain-door-g')], 'catalog_source_families_source_check');
    await refused('size family of a renoda-paint source (after 20261108120000)', [OBATCH, PRODUCT('chain-door-h', 'OBJECT'), FSOURCE('chain-door-h'), ...FAMILY('h', 'renoda-paint', FKEY, 'chain-door-h')], 'catalog_source_families_source_check');
    {
      const def = await client.query("SELECT c.conname, pg_get_constraintdef(c.oid) AS def, (SELECT array_agg(a.attname::text) FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)) AS cols FROM pg_constraint c WHERE c.conrelid = 'catalog_source_families'::regclass AND c.contype = 'c'");
      const rows = def.rows;
      if (rows.length !== 1 || rows[0].conname !== 'catalog_source_families_source_check' || JSON.stringify(rows[0].cols) !== '["source"]'
        || !/renoda-fixture/.test(rows[0].def) || !/renoda-blender/.test(rows[0].def) || !/'abo'/.test(rows[0].def))
        throw new Error('S3: catalog_source_families_source_check is not the single {source} CHECK allowing abo, renoda-blender and renoda-fixture: ' + JSON.stringify(rows));
      console.log('ok    S3 catalog_source_families_source_check (conkey {source}) allows abo, renoda-blender, renoda-fixture');
    }
    await accepted('remove the M5 batch again', ["DELETE FROM catalog_import_batches WHERE id = 'chain-obatch'"]);
    await accepted('remove the M4 rows again', ["DELETE FROM catalog_source_textures WHERE id = 'chain-t3'", "DELETE FROM catalog_source_products WHERE id = 'chain-sp'", "DELETE FROM catalog_import_batches WHERE id = 'chain-batch'"]);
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
    {
      const dv = async () => (await client.query("SELECT content_version AS v FROM products WHERE id = 'chain-door'")).rows[0].v;
      const d0 = await dv();
      await client.query("UPDATE product_opening_specs SET clear_width = 0.88 WHERE product_id = 'chain-door'");
      const d1 = await dv();
      await client.query("UPDATE product_opening_specs SET clear_width = 0.88 WHERE product_id = 'chain-door'");
      const d2 = await dv();
      if (d1 !== d0 + 1) throw new Error(`opening spec update bumped the content version by ${d1 - d0}, expected 1`);
      if (d2 !== d1) throw new Error('a no-op opening spec update bumped the content version');
      count += 2;
    }
    count += await s3CurtainSpecs(client, refused, accepted);
    count += await s3ConfigTemplates(client, refused, accepted);
    count += await s3StorageLeaf(client, refused, accepted);
    count += await s3ModularSystems(client, refused, accepted);
    count += await s3AssetDrape(client);
    count += await s3StorageModuleTypes(client);
  } finally { await client.end(); }
  record('S3 row-level contract', 'ok', `${count} cases`);
}

/**
 * CV3-09a: the five storage values of "ConfigModuleType" (20261204120000_cv3_storage_module_types) exist after the head migration, in
 * the order of the Prisma enum and the scene-schema list (kitchen types first), and the values are castable.
 */
async function s3StorageModuleTypes(client) {
  const labels = (await client.query("SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'ConfigModuleType' ORDER BY e.enumsortorder")).rows.map((r) => r.enumlabel);
  const storage = ['STORAGE', 'STORAGE_SLIDING', 'STORAGE_CORNER', 'STORAGE_FILLER', 'STORAGE_END_PANEL'];
  if (JSON.stringify(labels.slice(-5)) !== JSON.stringify(storage) || labels.length !== 16)
    throw new Error(`s3StorageModuleTypes: ConfigModuleType is ${labels.join(',')}`);
  for (const value of storage) await client.query(`SELECT '${value}'::"ConfigModuleType"`);
  return storage.length + 1;
}

/**
 * CV2-24 step 4c: the drape and fold columns of 20261114120000_catalog_asset_drape. Boundary values are accepted; a partial drape set, a
 * partial fold set, a fold without drape, NaN/Infinity, version 0, out-of-range numbers and `down >= bounds_height` are refused. Every accepted
 * case resets the row inside its own transaction, so the cases do not depend on each other.
 */
async function s3AssetDrape(client) {
  const has = (await client.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'assets_3d' AND column_name = 'drape_version'")).rowCount;
  if (!has) throw new Error('s3AssetDrape: assets_3d.drape_version is missing after the head migration');
  let cases = 0;
  const refused = async (...args) => { await expectRefused(client, ...args); cases++; };
  const accepted = async (...args) => { await expectAccepted(client, ...args); cases++; };
  const ID = "'chain-drape'";
  await client.query(`INSERT INTO assets_3d (id, product_id, tier, source_format, bounds_height, updated_at) VALUES (${ID}, 'chain-obj', 'TIER1_TEAM', 'GLB', 0.5, now())`);
  const DRAPE = (over = {}) => {
    const v = { drape_version: 1, drape_side: 0.055, drape_foot: 0.055, drape_down: 0.26, drape_ref_w: 1.0, drape_ref_l: 2.0, ...over };
    return Object.entries(v).map(([k, x]) => `${k} = ${x}`).join(', ');
  };
  const FOLD = (over = {}) => {
    const v = { fold_glb_url: "'u'", fold_mobile_glb_url: "'m'", fold_bounds_width: 1.1, fold_bounds_depth: 0.6, fold_bounds_height: 0.2, fold_triangle_count: 100, fold_file_size: 1000, ...over };
    return Object.entries(v).map(([k, x]) => `${k} = ${x}`).join(', ');
  };
  const RESET = `UPDATE assets_3d SET drape_version = NULL, drape_side = NULL, drape_foot = NULL, drape_down = NULL, drape_ref_w = NULL, drape_ref_l = NULL, fold_glb_url = NULL, fold_mobile_glb_url = NULL, fold_bounds_width = NULL, fold_bounds_depth = NULL, fold_bounds_height = NULL, fold_triangle_count = NULL, fold_file_size = NULL WHERE id = ${ID}`;
  const set = (assignments) => `UPDATE assets_3d SET ${assignments} WHERE id = ${ID}`;
  await accepted('a flat asset has no drape columns', [RESET]);
  await accepted('drape at the lower bounds', [set(DRAPE({ drape_side: 0, drape_foot: 0, drape_down: 0.01, drape_ref_w: 0.5, drape_ref_l: 0.5 })), RESET]);
  await accepted('drape at the upper bounds (down = 0.49 < bounds_height 0.5)', [set(DRAPE({ drape_side: 0.35, drape_foot: 0.35, drape_down: 0.49, drape_ref_w: 2.5, drape_ref_l: 2.5 })), RESET]);
  await accepted('drape and fold together', [set(`${DRAPE()}, ${FOLD()}`), RESET]);
  await accepted('fold at the upper bounds', [set(`${DRAPE()}, ${FOLD({ fold_bounds_width: 2.5, fold_bounds_depth: 2.5, fold_bounds_height: 2.5 })}`), RESET]);
  await refused('partial drape set', [set('drape_version = 1, drape_side = 0.05')], 'assets_3d_drape_all_or_none_check');
  await refused('drape version only', [set('drape_version = 1')], 'assets_3d_drape_all_or_none_check');
  await refused('drape without a version', [set(DRAPE({ drape_version: 'NULL' }))], 'assets_3d_drape_all_or_none_check');
  await refused('drape version 0', [set(DRAPE({ drape_version: 0 }))], 'assets_3d_drape_range_check');
  await refused('negative side', [set(DRAPE({ drape_side: -0.01 }))], 'assets_3d_drape_range_check');
  await refused('side above 0.35', [set(DRAPE({ drape_side: 0.36 }))], 'assets_3d_drape_range_check');
  await refused('foot above 0.35', [set(DRAPE({ drape_foot: 0.36 }))], 'assets_3d_drape_range_check');
  await refused('down = 0', [set(DRAPE({ drape_down: 0 }))], 'assets_3d_drape_range_check');
  await refused('down above 0.6', [set(`${DRAPE({ drape_down: 0.61 })}, bounds_height = 1`)], 'assets_3d_drape_range_check');
  await refused('ref width below 0.5', [set(DRAPE({ drape_ref_w: 0.49 }))], 'assets_3d_drape_range_check');
  await refused('ref length above 2.5', [set(DRAPE({ drape_ref_l: 2.51 }))], 'assets_3d_drape_range_check');
  for (const bad of ["'NaN'::float8", "'Infinity'::float8", "'-Infinity'::float8"]) {
    await refused(`side ${bad}`, [set(DRAPE({ drape_side: bad }))], 'assets_3d_drape_range_check');
    // NaN and +Infinity sort above every number in PostgreSQL, so `down < bounds_height` refuses them first; -Infinity reaches the range check.
    await refused(`down ${bad}`, [set(`${DRAPE({ drape_down: bad })}, bounds_height = 1`)], bad === "'-Infinity'::float8" ? 'assets_3d_drape_range_check' : 'assets_3d_drape_down_height_check');
  }
  await refused('down equal to bounds_height', [set(DRAPE({ drape_down: 0.5 }))], 'assets_3d_drape_down_height_check');
  await refused('down above bounds_height', [set(DRAPE({ drape_down: 0.6 }))], 'assets_3d_drape_down_height_check');
  await refused('fold without drape', [set(FOLD())], 'assets_3d_fold_needs_drape_check');
  await refused('partial fold set', [set(`${DRAPE()}, fold_glb_url = 'u'`)], 'assets_3d_fold_all_or_none_check');
  await refused('fold without its mobile url', [set(`${DRAPE()}, ${FOLD({ fold_mobile_glb_url: 'NULL' })}`)], 'assets_3d_fold_all_or_none_check');
  await refused('empty fold url', [set(`${DRAPE()}, ${FOLD({ fold_glb_url: "''" })}`)], 'assets_3d_fold_range_check');
  await refused('fold width 0', [set(`${DRAPE()}, ${FOLD({ fold_bounds_width: 0 })}`)], 'assets_3d_fold_range_check');
  await refused('fold depth above 2.5', [set(`${DRAPE()}, ${FOLD({ fold_bounds_depth: 2.6 })}`)], 'assets_3d_fold_range_check');
  await refused('fold height NaN', [set(`${DRAPE()}, ${FOLD({ fold_bounds_height: "'NaN'::float8" })}`)], 'assets_3d_fold_range_check');
  await refused('fold triangle count 0', [set(`${DRAPE()}, ${FOLD({ fold_triangle_count: 0 })}`)], 'assets_3d_fold_range_check');
  await refused('fold file size 0', [set(`${DRAPE()}, ${FOLD({ fold_file_size: 0 })}`)], 'assets_3d_fold_range_check');
  await accepted('cleanup drape asset', [`DELETE FROM assets_3d WHERE id = ${ID}`]);
  return cases;
}

/**
 * CV2-21 step 21a0 (spec 3.5, R6): `product_curtain_specs` of 20261110140000. A type outside the enum is refused; a SURFACE product's row
 * is refused on insert and on a `product_id` update (shared `require_object_product_parent`); an insert and a changed-value update bump
 * `content_version`, a same-value update does not; deleting the product cascades through the spec row without error.
 */
async function s3CurtainSpecs(client, refused, accepted) {
  let count = 0;
  const ver = async (id) => (await client.query('SELECT content_version AS v FROM products WHERE id = $1', [id])).rows[0].v;
  await accepted('curtain product (OBJECT)', [PRODUCT('chain-curt', 'OBJECT'), PRODUCT('chain-curt2', 'OBJECT')]);
  await refused('curtain type outside the enum', ["INSERT INTO product_curtain_specs (product_id, curtain_type) VALUES ('chain-curt', 'VELVET')"], 'invalid input value for enum');
  await refused('curtain spec on a SURFACE', ["INSERT INTO product_curtain_specs (product_id, curtain_type) VALUES ('chain-surf', 'SHEER')"], 'product_curtain_spec_object_only');
  const c0 = await ver('chain-curt');
  await client.query("INSERT INTO product_curtain_specs (product_id, curtain_type) VALUES ('chain-curt', 'SHEER')");
  const c1 = await ver('chain-curt');
  if (c1 !== c0 + 1) throw new Error(`curtain spec insert bumped the content version by ${c1 - c0}, expected 1`);
  await accepted('second curtain spec row', ["INSERT INTO product_curtain_specs (product_id, curtain_type) VALUES ('chain-curt2', 'DRAPE')"]);
  await refused('curtain spec re-pointed to a SURFACE', ["UPDATE product_curtain_specs SET product_id = 'chain-surf' WHERE product_id = 'chain-curt'"], 'product_curtain_spec_object_only');
  await client.query("UPDATE product_curtain_specs SET curtain_type = 'SHEER' WHERE product_id = 'chain-curt'");
  const c2 = await ver('chain-curt');
  if (c2 !== c1) throw new Error('a same-value curtain spec update bumped the content version');
  await client.query("UPDATE product_curtain_specs SET curtain_type = 'BLACKOUT' WHERE product_id = 'chain-curt'");
  const c3 = await ver('chain-curt');
  if (c3 !== c1 + 1) throw new Error(`a changed curtain type bumped the content version by ${c3 - c1}, expected 1`);
  await accepted('hard delete cascades the curtain spec', ["DELETE FROM products WHERE id = 'chain-curt'"]);
  const left = (await client.query("SELECT count(*)::int AS n FROM product_curtain_specs WHERE product_id = 'chain-curt'")).rows[0].n;
  if (left !== 0) throw new Error('the curtain spec row survived its product');
  await accepted('cleanup curtain product 2', ["DELETE FROM products WHERE id = 'chain-curt2'"]);
  count += 4; // the bump checks (insert, same-value, changed value) and the cascade count; refused/accepted count themselves
  return count;
}

/**
 * CV3-01b: the template, revision, leaf and platform-owner guards of 20261030120000/20261030120100 (fixture rows in
 * chain-head.sql); CV3-02a: the carcass freeze of 20261030140000; CV3-02c: the template seed key of 20261030150000.
 */
async function s3ConfigTemplates(client, refused, accepted) {
  const hasConfig = (await client.query("SELECT to_regclass('public.config_lines') AS r")).rows[0].r;
  if (!hasConfig) return 0;
  let count = 0;
  const leaf = "(SELECT id FROM categories WHERE slug = 'mutfak-modulu')";
  const rev = (pid, n, payload = '{"params": {"width": {"min": 0.3, "max": 1.2}, "height": {"min": 0.72, "max": 0.72}, "depth": {"min": 0.56, "max": 0.56}}, "options": {}, "finishKinds": []}') =>
    `INSERT INTO product_config_template_revs (product_id, rev, payload_version, payload, created_by_id) VALUES ('${pid}', ${n}, 1, '${payload}'::jsonb, 'chain-user-u')`;
  const tpl = (pid, line = 'chain-line') => `INSERT INTO product_config_templates (product_id, line_id, module_type, current_rev, updated_at) VALUES ('${pid}', '${line}', 'BASE', 1, now())`;
  const product = (id, vendor = 'chain-platform', category = leaf, price = 0, kind = 'OBJECT') =>
    `INSERT INTO products (id, vendor_id, category_id, name, slug, price, width, depth, height, kind, updated_at) VALUES ('${id}', '${vendor}', ${category}, '${id}', '${id}', ${price}, 0.6, 0.56, 0.72, '${kind}', now())`;
  const r = async (...args) => { await refused(...args); count++; };
  const a = async (...args) => { await accepted(...args); count++; };
  // revisions: immutable, deleted only through the product
  await r('revision update', ["UPDATE product_config_template_revs SET payload = '{}'::jsonb WHERE product_id = 'chain-tpl'"], 'product_config_template_revs_immutable');
  await r('revision delete while the product exists', ["DELETE FROM product_config_template_revs WHERE product_id = 'chain-tpl'"], 'product_config_template_revs_delete_guard');
  await r('revision payload repeats its key', [rev('chain-tpl', 2, '{"productId": "chain-tpl", "params": {}}')], 'product_config_template_revs_payload_shape');
  await r('revision without a template at commit', [rev('chain-obj', 1)], 'product_config_template_revs_template_required');
  // templates: identity immutable, pointer forward only and onto an existing revision, delete only through the product
  await r('template delete while the product exists', ["DELETE FROM product_config_templates WHERE product_id = 'chain-tpl'"], 'product_config_templates_delete_guard');
  await r('template module type change', ["UPDATE product_config_templates SET module_type = 'WALL' WHERE product_id = 'chain-tpl'"], 'product_config_templates_identity_immutable');
  await r('template pointer onto a missing revision', ["UPDATE product_config_templates SET current_rev = 5 WHERE product_id = 'chain-tpl'"], 'product_config_templates_product_id_current_rev_fkey');
  await r('template on a SURFACE product', [tpl('chain-surf')], 'product_config_templates_object_parent');
  const version = async () => (await client.query("SELECT content_version AS v FROM products WHERE id = 'chain-tpl'")).rows[0].v;
  const v0 = await version();
  await a('append revision 2 alone', [rev('chain-tpl', 2)]);
  const v1 = await version();
  await a('move the pointer to revision 2', ["UPDATE product_config_templates SET current_rev = 2 WHERE product_id = 'chain-tpl'"]);
  const v2 = await version();
  if (v1 !== v0 || v2 !== v1 + 1) throw new Error(`template content version: revision insert +${v1 - v0} (expected 0), pointer move +${v2 - v1} (expected 1)`);
  await r('template pointer backwards', ["UPDATE product_config_templates SET current_rev = 1 WHERE product_id = 'chain-tpl'"], 'product_config_templates_rev_forward');
  // template product shape, owner and category at commit; the leaf is exclusive both ways
  await r('template product price', ["UPDATE products SET price = 10 WHERE id = 'chain-tpl'"], 'config_template_product_shape');
  await r('template product bundle', ["UPDATE products SET is_bundle = true WHERE id = 'chain-tpl'"], 'config_template_product_shape');
  await r('template product leaves the leaf', ["UPDATE products SET category_id = 'chain-cat' WHERE id = 'chain-tpl'"], 'config_template_category');
  await r('template product of another vendor', [product('chain-tpl-x', 'chain-vendor'), rev('chain-tpl-x', 1), tpl('chain-tpl-x')], 'config_template_vendor_match');
  await r('ordinary product in the leaf', [product('chain-leaf-x', 'chain-vendor', leaf, 10)], 'config_module_category_exclusive');
  await r('ordinary product moved into the leaf', [`UPDATE products SET category_id = ${leaf} WHERE id = 'chain-obj'`], 'config_module_category_exclusive');
  await a('a second template product in one transaction', [product('chain-tpl-2'), rev('chain-tpl-2', 1), tpl('chain-tpl-2')]);
  await a('hard delete cascades the template and its revisions', ["DELETE FROM products WHERE id = 'chain-tpl-2'"]);
  const left = (await client.query("SELECT (SELECT count(*) FROM product_config_templates WHERE product_id = 'chain-tpl-2') + (SELECT count(*) FROM product_config_template_revs WHERE product_id = 'chain-tpl-2') AS n")).rows[0].n;
  if (Number(left) !== 0) throw new Error('the product cascade left template rows behind');
  // lines and the platform owner
  await r('line slug', ["UPDATE config_lines SET slug = 'Chain Line' WHERE id = 'chain-line'"], 'config_lines_slug_valid');
  await r('line owner change', ["UPDATE config_lines SET owner_vendor_id = 'chain-vendor' WHERE id = 'chain-line'"], 'config_lines_owner_immutable');
  await r('PLATFORM line of an ordinary vendor', ["INSERT INTO config_lines (id, slug, owner_vendor_id, owner_kind, name, kind, carcass_defaults, options, updated_at) VALUES ('chain-line-x', 'chain-line-x', 'chain-vendor', 'PLATFORM', 'X', 'KITCHEN', '{}', '{}', now())"], 'config_line_owner_kind');
  await r('VENDOR line of the platform vendor', ["INSERT INTO config_lines (id, slug, owner_vendor_id, owner_kind, name, kind, carcass_defaults, options, updated_at) VALUES ('chain-line-y', 'chain-line-y', 'chain-platform', 'VENDOR', 'Y', 'KITCHEN', '{}', '{}', now())"], 'config_line_owner_kind');
  await r('platform binding removed while its line exists', ["DELETE FROM platform_vendors WHERE vendor_id = 'chain-platform'"], 'config_line_owner_kind');
  await r('platform vendor approved', ["UPDATE vendor_profiles SET status = 'APPROVED' WHERE id = 'chain-platform'"], 'platform_vendor_suspended');
  await r('a second platform binding for the purpose', ["INSERT INTO platform_vendors (vendor_id, purpose) VALUES ('chain-vendor', 'CONFIG_LINE')"], 'platform_vendors_purpose_key');
  await a('an ordinary vendor status change stays free', ["UPDATE vendor_profiles SET status = 'SUSPENDED' WHERE id = 'chain-vendor'", "UPDATE vendor_profiles SET status = 'APPROVED' WHERE id = 'chain-vendor'"]);
  // 20261030130000_cv3_reserved_guards: the leaf identity and its rule are fixed; the platform owner's identity is reserved
  const guard = 'config_module_category_reserved';
  await r('leaf slug rename', ["UPDATE categories SET slug = 'mutfak-modulu-x' WHERE slug = 'mutfak-modulu'"], guard);
  await r('leaf moved', ["UPDATE categories SET parent_id = 'chain-cat' WHERE slug = 'mutfak-modulu'"], guard);
  await r('leaf shown before 05a', ["UPDATE categories SET status = 'ACTIVE' WHERE slug = 'mutfak-modulu'"], guard);
  await r('leaf deleted', ["DELETE FROM categories WHERE slug = 'mutfak-modulu'"], guard);
  await r('a child under the leaf', [`INSERT INTO categories (id, parent_id, name, slug, depth) VALUES ('chain-leaf-child', ${leaf}, 'X', 'chain-leaf-child', 2)`], guard);
  await r('a category moved under the leaf', [`UPDATE categories SET parent_id = ${leaf} WHERE id = 'chain-cat'`], guard);
  await r('another category takes the slug', ["UPDATE categories SET slug = 'mutfak-modulu' WHERE id = 'chain-cat'"], guard);
  await r('leaf rule changed', [`UPDATE category_placement_rules SET allowed_anchors = ARRAY['FLOOR','WALL']::"AnchorType"[] WHERE category_id = ${leaf}`], guard);
  await r('leaf rule deleted', [`DELETE FROM category_placement_rules WHERE category_id = ${leaf}`], guard);
  await r('platform owner e-mail squatted', ["INSERT INTO users (id, email, password_hash, name, updated_at) VALUES ('chain-squat', 'Platform-Lines@renoda.invalid', 'x', 'Squat', now())"], 'users_platform_owner_email_reserved');
  await r('platform owner store slug squatted', ["UPDATE vendor_profiles SET slug = 'renoda-standart-seri' WHERE id = 'chain-vendor'"], 'vendor_profiles_platform_owner_slug_reserved');
  // 20261030140000_cv3_carcass_freeze (CV3-02a §8): carcass defaults change only while DRAFT, leaving DRAFT needs all six
  // numeric keys, and a line never returns to DRAFT. Its own line, so the cases above are untouched.
  if ((await client.query("SELECT to_regproc('public.config_lines_carcass_guard') AS r")).rows[0].r) {
    const six = (panelT = '0.018') => `{"panelT": ${panelT}, "backT": 0.008, "plinthH": 0.1, "worktopT": 0.04, "toeRecess": 0.05, "wallUnitBottom": 1.45}`;
    const line = (id, status, carcass) =>
      `INSERT INTO config_lines (id, slug, owner_vendor_id, owner_kind, name, kind, status, carcass_defaults, options, updated_at) VALUES ('${id}', '${id}', 'chain-platform', 'PLATFORM', 'F', 'KITCHEN', '${status}', '${carcass}'::jsonb, '{}'::jsonb, now())`;
    const set = (assignments) => `UPDATE config_lines SET ${assignments} WHERE id = 'chain-line-f'`;
    await r('line inserted outside DRAFT without all six carcass keys', [line('chain-line-f0', 'ACTIVE', '{"panelT": 0.018}')], 'config_lines_carcass_complete');
    await a('a DRAFT line with partial carcass defaults', [line('chain-line-f', 'DRAFT', '{"panelT": 0.018}')]);
    await a('carcass defaults change while DRAFT', [set(`carcass_defaults = '{"panelT": 0.019}'::jsonb`)]);
    await r('leaving DRAFT without all six keys', [set("status = 'ACTIVE'")], 'config_lines_carcass_complete');
    await r('a key that is not a number does not count', [set(`carcass_defaults = '${six('"0.018"')}'::jsonb, status = 'ACTIVE'`)], 'config_lines_carcass_complete');
    await a('leaving DRAFT with all six keys in the same statement', [set(`carcass_defaults = '${six()}'::jsonb, status = 'ACTIVE'`)]);
    await r('carcass defaults change after DRAFT', [set(`carcass_defaults = '${six('0.019')}'::jsonb`)], 'config_lines_carcass_frozen');
    await r('carcass key removed after DRAFT', [set(`carcass_defaults = carcass_defaults - 'toeRecess'`)], 'config_lines_carcass_frozen');
    await r('back to DRAFT', [set("status = 'DRAFT'")], 'config_lines_carcass_frozen');
    await a('the same defaults in another key order, name, options and HIDDEN stay free', [
      set(`carcass_defaults = '{"wallUnitBottom": 1.45, "toeRecess": 0.05, "worktopT": 0.04, "plinthH": 0.1, "backT": 0.008, "panelT": 0.018}'::jsonb, name = 'F2', options = '{"handle": []}'::jsonb, status = 'HIDDEN'`),
    ]);
    await a('a line without templates is deleted', ["DELETE FROM config_lines WHERE id = 'chain-line-f'"]);
  }
  // 20261030150000_cv3_template_seed_key (CV3-02c): a seed key is unique per line, shaped like a slug, and optional.
  if ((await client.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'product_config_templates' AND column_name = 'seed_key'")).rowCount) {
    const keyed = (pid, key, line = 'chain-line') =>
      `INSERT INTO product_config_templates (product_id, line_id, module_type, current_rev, seed_key, updated_at) VALUES ('${pid}', '${line}', 'BASE', 1, ${key === null ? 'NULL' : `'${key}'`}, now())`;
    const keyedLine = "INSERT INTO config_lines (id, slug, owner_vendor_id, owner_kind, name, kind, carcass_defaults, options, updated_at) VALUES ('chain-line-k', 'chain-line-k', 'chain-platform', 'PLATFORM', 'K', 'KITCHEN', '{}', '{}', now())";
    await a('a seed key on an existing template', ["UPDATE product_config_templates SET seed_key = 'alt-dolap' WHERE product_id = 'chain-tpl'"]);
    await r('the same seed key twice on one line', [product('chain-tpl-k1'), rev('chain-tpl-k1', 1), keyed('chain-tpl-k1', 'alt-dolap')], 'product_config_templates_line_id_seed_key_key');
    await r('a seed key that is not slug-shaped', [product('chain-tpl-k2'), rev('chain-tpl-k2', 1), keyed('chain-tpl-k2', 'Alt Dolap')], 'product_config_templates_seed_key_valid');
    await a('the same seed key on another line, and NULL keys repeat', [
      keyedLine,
      product('chain-tpl-k3'), rev('chain-tpl-k3', 1), keyed('chain-tpl-k3', 'alt-dolap', 'chain-line-k'),
      product('chain-tpl-k4'), rev('chain-tpl-k4', 1), keyed('chain-tpl-k4', null),
      product('chain-tpl-k5'), rev('chain-tpl-k5', 1), keyed('chain-tpl-k5', null),
    ]);
    await a('keyed templates go with their products', [
      "DELETE FROM products WHERE id IN ('chain-tpl-k3', 'chain-tpl-k4', 'chain-tpl-k5')",
      "DELETE FROM config_lines WHERE id = 'chain-line-k'",
      "UPDATE product_config_templates SET seed_key = NULL WHERE product_id = 'chain-tpl'",
    ]);
  }
  return count;
}

/**
 * CV3-09f (20261204120100_cv3_storage_module_leaf, §16 R4): the second reserved leaf `dolap-modulu` under `depolama` (HIDDEN, childless, with
 * its placement rule) and the two functions now keyed on both leaves. A template's category is the leaf of its line's kind (both
 * directions refused), each leaf holds template products only, and the guard fixes the identity of both leaves.
 */
async function s3StorageLeaf(client, refused, accepted) {
  if (!(await client.query("SELECT 1 FROM categories WHERE slug = 'dolap-modulu'")).rowCount) throw new Error('s3StorageLeaf: dolap-modulu is missing after the head migration');
  const shape = (await client.query("SELECT c.status::text AS status, p.slug AS parent, (SELECT count(*) FROM categories k WHERE k.parent_id = c.id) AS kids, (SELECT count(*) FROM category_placement_rules r WHERE r.category_id = c.id AND r.default_anchor = 'FLOOR' AND r.carries_items AND r.accepts_recessed AND cardinality(r.allowed_anchors) = 0) AS rules FROM categories c JOIN categories p ON p.id = c.parent_id WHERE c.slug = 'dolap-modulu'")).rows[0];
  if (!shape || shape.status !== 'HIDDEN' || shape.parent !== 'depolama' || Number(shape.kids) !== 0 || Number(shape.rules) !== 1)
    throw new Error(`s3StorageLeaf: the dolap-modulu leaf has the wrong shape ${JSON.stringify(shape)}`);
  let count = 1;
  const kitchenLeaf = "(SELECT id FROM categories WHERE slug = 'mutfak-modulu')";
  const storageLeaf = "(SELECT id FROM categories WHERE slug = 'dolap-modulu')";
  const payload = '{"params": {"width": {"min": 0.4, "max": 1.2}, "height": {"min": 2, "max": 2.8}, "depth": {"min": 0.5, "max": 0.65}}, "options": {}, "finishKinds": []}';
  const line = "INSERT INTO config_lines (id, slug, owner_vendor_id, owner_kind, name, kind, carcass_defaults, options, updated_at) VALUES ('chain-line-s', 'chain-line-s', 'chain-platform', 'PLATFORM', 'S', 'STORAGE', '{}', '{}', now())";
  const product = (id, category, vendor = 'chain-platform', price = 0) =>
    `INSERT INTO products (id, vendor_id, category_id, name, slug, price, width, depth, height, kind, updated_at) VALUES ('${id}', '${vendor}', ${category}, '${id}', '${id}', ${price}, 0.6, 0.58, 2.2, 'OBJECT', now())`;
  const rev = (id) => `INSERT INTO product_config_template_revs (product_id, rev, payload_version, payload, created_by_id) VALUES ('${id}', 1, 1, '${payload}'::jsonb, 'chain-user-u')`;
  const tpl = (id, lineId, type) => `INSERT INTO product_config_templates (product_id, line_id, module_type, current_rev, updated_at) VALUES ('${id}', '${lineId}', '${type}', 1, now())`;
  const r = async (...args) => { await refused(...args); count++; };
  const a = async (...args) => { await accepted(...args); count++; };
  await a('a STORAGE line', [line]);
  await a('a storage template in dolap-modulu', [product('chain-st-1', storageLeaf), rev('chain-st-1'), tpl('chain-st-1', 'chain-line-s', 'STORAGE')]);
  await a('a storage filler template in dolap-modulu', [product('chain-st-2', storageLeaf), rev('chain-st-2'), tpl('chain-st-2', 'chain-line-s', 'STORAGE_FILLER')]);
  await r('a storage template in mutfak-modulu', [product('chain-st-x', kitchenLeaf), rev('chain-st-x'), tpl('chain-st-x', 'chain-line-s', 'STORAGE')], 'config_template_category');
  await r('a kitchen template in dolap-modulu', [product('chain-st-y', storageLeaf), rev('chain-st-y'), tpl('chain-st-y', 'chain-line', 'BASE')], 'config_template_category');
  await r('a storage template in an ordinary category', [product('chain-st-z', "'chain-cat'"), rev('chain-st-z'), tpl('chain-st-z', 'chain-line-s', 'STORAGE')], 'config_template_category');
  await r('a storage template product of another vendor', [product('chain-st-v', storageLeaf, 'chain-vendor'), rev('chain-st-v'), tpl('chain-st-v', 'chain-line-s', 'STORAGE')], 'config_template_vendor_match');
  await r('a storage template product with a price', ["UPDATE products SET price = 5 WHERE id = 'chain-st-1'"], 'config_template_product_shape');
  await r('a storage template product leaves its leaf', ["UPDATE products SET category_id = 'chain-cat' WHERE id = 'chain-st-1'"], 'config_template_category');
  await r('a storage template product moved to the kitchen leaf', [`UPDATE products SET category_id = ${kitchenLeaf} WHERE id = 'chain-st-1'`], 'config_template_category');
  await r('an ordinary product in dolap-modulu', [product('chain-st-o', storageLeaf, 'chain-vendor', 10)], 'config_module_category_exclusive');
  await r('an ordinary product moved into dolap-modulu', [`UPDATE products SET category_id = ${storageLeaf} WHERE id = 'chain-obj'`], 'config_module_category_exclusive');
  await r('an ordinary product still refused in mutfak-modulu', [product('chain-st-k', kitchenLeaf, 'chain-vendor', 10)], 'config_module_category_exclusive');
  const guard = 'config_module_category_reserved';
  await r('storage leaf slug rename', ["UPDATE categories SET slug = 'dolap-modulu-x' WHERE slug = 'dolap-modulu'"], guard);
  await r('storage leaf moved', ["UPDATE categories SET parent_id = 'chain-cat' WHERE slug = 'dolap-modulu'"], guard);
  await r('storage leaf shown', ["UPDATE categories SET status = 'ACTIVE' WHERE slug = 'dolap-modulu'"], guard);
  await r('storage leaf deleted', ["DELETE FROM categories WHERE slug = 'dolap-modulu'"], guard);
  await r('a child under the storage leaf', [`INSERT INTO categories (id, parent_id, name, slug, depth) VALUES ('chain-st-child', ${storageLeaf}, 'X', 'chain-st-child', 2)`], guard);
  await r('a category moved under the storage leaf', [`UPDATE categories SET parent_id = ${storageLeaf} WHERE id = 'chain-cat'`], guard);
  await r('another category takes the storage slug', ["UPDATE categories SET slug = 'dolap-modulu' WHERE id = 'chain-cat'"], guard);
  await r('a new category inserted with the storage slug', ["INSERT INTO categories (id, name, slug, depth) VALUES ('chain-st-dup', 'X', 'dolap-modulu', 0)"], guard);
  await r('storage leaf rule changed', [`UPDATE category_placement_rules SET allowed_anchors = ARRAY['FLOOR','WALL']::"AnchorType"[] WHERE category_id = ${storageLeaf}`], guard);
  await r('storage leaf rule deleted', [`DELETE FROM category_placement_rules WHERE category_id = ${storageLeaf}`], guard);
  await r('the kitchen leaf is still fixed', ["UPDATE categories SET status = 'ACTIVE' WHERE slug = 'mutfak-modulu'"], guard);
  await a('storage templates go with their products', ["DELETE FROM products WHERE id IN ('chain-st-1', 'chain-st-2')", "DELETE FROM config_lines WHERE id = 'chain-line-s'"]);
  return count;
}

/**
 * MOD-1b: every named constraint of 20261104140000_mod_modular_systems has one failing case (fixture rows in
 * chain-head.sql: ACTIVE chain-sys with a NULL-variant row for chain-mod-p1 and a variant row for chain-mod-p3, ACTIVE
 * chain-sys-2 without mapping, DRAFT chain-sys-d with revision 1), plus the accepted paths the guards must leave open.
 */
async function s3ModularSystems(client, refused, accepted) {
  if (!(await client.query("SELECT to_regclass('public.modular_systems') AS r")).rows[0].r) return 0;
  let count = 0;
  const r = async (...args) => { await refused(...args); count++; };
  const a = async (...args) => { await accepted(...args); count++; };
  const system = (id, extra = {}) => {
    const cols = { id: `'${id}'`, vendor_id: "'chain-vendor'", slug: `'${id}'`, name: "'S'", category_id: "'chain-mod-root'", updated_at: 'now()', ...extra };
    return `INSERT INTO modular_systems (${Object.keys(cols).join(', ')}) VALUES (${Object.values(cols).join(', ')})`;
  };
  const rev = (sid, n, payload = '{"payloadVersion": 1}', version = 1) =>
    `INSERT INTO modular_system_revs (system_id, rev, payload_version, payload, created_by_id) VALUES ('${sid}', ${n}, ${version}, '${payload}'::jsonb, 'chain-user-u')`;
  const map = (id, sid, moduleKey, finishKey, pid, vid = null) =>
    `INSERT INTO modular_system_products (id, system_id, module_key, finish_key, product_id, variant_id, updated_at) VALUES ('${id}', '${sid}', '${moduleKey}', '${finishKey}', '${pid}', ${vid === null ? 'NULL' : `'${vid}'`}, now())`;
  // revisions: immutable, deleted only through the system's cascade
  await r('modular revision update', ["UPDATE modular_system_revs SET payload = '{}'::jsonb WHERE system_id = 'chain-sys'"], 'modular_system_revs_immutable');
  await r('modular revision delete while the system exists', ["DELETE FROM modular_system_revs WHERE system_id = 'chain-sys'"], 'modular_system_revs_delete_guard');
  await r('modular revision 0', [rev('chain-sys', 0)], 'modular_system_revs_rev_positive');
  await r('modular revision payload version 0', [rev('chain-sys', 2, '{}', 0)], 'modular_system_revs_payload_version_positive');
  await r('modular revision payload not an object', [rev('chain-sys', 2, '[]')], 'modular_system_revs_payload_shape');
  await r('modular revision payload over 40 kB', [rev('chain-sys', 2, `{"x": "${'a'.repeat(40_001)}"}`)], 'modular_system_revs_payload_shape');
  // systems: value rules
  await r('modular slug reserved (revisions)', [system('chain-sys-x', { slug: "'revisions'" })], 'modular_systems_slug_valid');
  await r('modular slug reserved (by-product)', [system('chain-sys-x', { slug: "'by-product'" })], 'modular_systems_slug_valid');
  await r('modular slug upper case', [system('chain-sys-x', { slug: "'Chain-Sys'" })], 'modular_systems_slug_valid');
  await r('modular name untrimmed', [system('chain-sys-x', { name: "' S'" })], 'modular_systems_name_valid');
  await r('modular name empty', [system('chain-sys-x', { name: "''" })], 'modular_systems_name_valid');
  await r('modular kind WARDROBE stays reserved', [system('chain-sys-x', { kind: "'WARDROBE'" })], 'modular_systems_kind_v2');
  // MOD-9a (20261114120000): STORAGE systems are accepted; the kind stays immutable either way.
  await a('modular kind STORAGE', [system('chain-sys-st', { kind: "'STORAGE'" })]);
  await r('modular kind change SOFA -> STORAGE', ["UPDATE modular_systems SET kind = 'STORAGE' WHERE id = 'chain-sys'"], 'modular_systems_identity_immutable');
  await r('modular content version 0', ["UPDATE modular_systems SET content_version = 0 WHERE id = 'chain-sys'"], 'modular_systems_content_version_positive');
  await r('modular ACTIVE without a revision', [system('chain-sys-x', { status: "'ACTIVE'" })], 'modular_systems_rev_state');
  // systems: guards
  await r('modular vendor change', ["UPDATE modular_systems SET vendor_id = 'chain-vendor-2' WHERE id = 'chain-sys'"], 'modular_systems_identity_immutable');
  await r('modular category change', ["UPDATE modular_systems SET category_id = 'chain-mod-leaf' WHERE id = 'chain-sys'"], 'modular_systems_identity_immutable');
  await r('modular kind change', ["UPDATE modular_systems SET kind = 'WARDROBE' WHERE id = 'chain-sys'"], 'modular_systems_identity_immutable');
  await r('modular pointer back to NULL', ["UPDATE modular_systems SET current_rev = NULL WHERE id = 'chain-sys-d'"], 'modular_systems_rev_forward');
  await r('modular ACTIVE pointer moves without publishing', [rev('chain-sys-2', 2), "UPDATE modular_systems SET current_rev = 2 WHERE id = 'chain-sys-2'"], 'modular_systems_published_rev_state');
  await r('modular published revision above the current one', ["UPDATE modular_systems SET status = 'HIDDEN', published_rev = 2 WHERE id = 'chain-sys-2'"], 'modular_systems_published_rev_valid');
  await a('modular revision 2 and the pointer forward, published while ACTIVE', [rev('chain-sys-2', 2), "UPDATE modular_systems SET current_rev = 2, published_rev = 2 WHERE id = 'chain-sys-2'"]);
  await a('modular revision 3 appended while HIDDEN stays unpublished', ["UPDATE modular_systems SET status = 'HIDDEN' WHERE id = 'chain-sys-2'", rev('chain-sys-2', 3), "UPDATE modular_systems SET current_rev = 3 WHERE id = 'chain-sys-2'"]);
  await r('modular HIDDEN -> ACTIVE without publishing the current revision', ["UPDATE modular_systems SET status = 'ACTIVE' WHERE id = 'chain-sys-2'"], 'modular_systems_published_rev_state');
  await r('modular published revision backwards', ["UPDATE modular_systems SET published_rev = 1 WHERE id = 'chain-sys-2'"], 'modular_systems_published_forward');
  await a('modular HIDDEN -> ACTIVE publishes the current revision', ["UPDATE modular_systems SET status = 'ACTIVE', published_rev = 3 WHERE id = 'chain-sys-2'"]);
  await r('modular pointer backwards', ["UPDATE modular_systems SET current_rev = 2 WHERE id = 'chain-sys-2'"], 'modular_systems_rev_forward');
  await r('modular pointer onto a missing revision', ["UPDATE modular_systems SET current_rev = 5 WHERE id = 'chain-sys-d'"], 'modular_systems_id_current_rev_fkey');
  await r('modular ACTIVE -> DRAFT', ["UPDATE modular_systems SET status = 'DRAFT' WHERE id = 'chain-sys'"], 'modular_systems_status_path');
  await r('modular DRAFT -> HIDDEN', ["UPDATE modular_systems SET status = 'HIDDEN' WHERE id = 'chain-sys-d'"], 'modular_systems_status_path');
  await a('modular ACTIVE -> HIDDEN -> ACTIVE', ["UPDATE modular_systems SET status = 'HIDDEN' WHERE id = 'chain-sys-2'", "UPDATE modular_systems SET status = 'ACTIVE' WHERE id = 'chain-sys-2'"]);
  await r('modular HIDDEN -> DRAFT', ["UPDATE modular_systems SET status = 'HIDDEN' WHERE id = 'chain-sys-2'", "UPDATE modular_systems SET status = 'DRAFT' WHERE id = 'chain-sys-2'"], 'modular_systems_status_path');
  await r('modular delete of an ACTIVE system', ["DELETE FROM modular_systems WHERE id = 'chain-sys-2'"], 'modular_systems_delete_guard');
  await a('modular DRAFT system: revision, pointer while DRAFT, name change', [system('chain-sys-y'), rev('chain-sys-y', 1), "UPDATE modular_systems SET current_rev = 1, name = 'Y' WHERE id = 'chain-sys-y'"]);
  await a('modular DRAFT system with revisions deleted by cascade (circular FK)', ["DELETE FROM modular_systems WHERE id IN ('chain-sys-y', 'chain-sys-d')"]);
  const leftRevs = (await client.query("SELECT count(*)::int AS n FROM modular_system_revs WHERE system_id IN ('chain-sys-y', 'chain-sys-d')")).rows[0].n;
  if (leftRevs !== 0) throw new Error('the system cascade left revision rows behind');
  // mapping: value rules and partial uniques
  await r('modular mapping key format', [map('chain-map-x', 'chain-sys', 'Seat', 'dove', 'chain-mod-p2')], 'modular_system_products_keys_valid');
  await r('modular mapping finish key too long', [map('chain-map-x', 'chain-sys', 'seat2', 'a'.repeat(41), 'chain-mod-p2')], 'modular_system_products_keys_valid');
  await r('modular product mapped twice without a variant', [map('chain-map-x', 'chain-sys', 'seat', 'linen', 'chain-mod-p1')], 'modular_system_products_product_uniq');
  await r('modular variant mapped twice', [map('chain-map-x', 'chain-sys', 'arm', 'linen', 'chain-mod-p3', 'chain-mod-p3-v1')], 'modular_system_products_variant_uniq');
  await r('modular module x finish mapped twice', [map('chain-map-x', 'chain-sys', 'seat', 'dove', 'chain-mod-p2')], 'modular_system_products_system_id_module_key_finish_key_key');
  // mapping: consistency at commit
  await r('modular mapping of a bundle (product turned bundle)', ["UPDATE products SET is_bundle = true WHERE id = 'chain-mod-p1'"], 'modular_mapping_product_shape');
  // A product's vendor never changes (products_vendor_immutable fires first); the mapping trigger still lists vendor_id.
  await r('modular mapped product vendor change', ["UPDATE products SET vendor_id = 'chain-vendor-2' WHERE id = 'chain-mod-p1'"], 'products_vendor_immutable');
  await r('modular mapping of another vendor\'s product', [
    "INSERT INTO products (id, vendor_id, category_id, name, slug, price, width, depth, height, updated_at) VALUES ('chain-mod-o', 'chain-vendor-2', 'chain-mod-leaf', 'O', 'chain-mod-o', 1, 1, 1, 1, now())",
    map('chain-map-x', 'chain-sys', 'seat2', 'dove', 'chain-mod-o'),
  ], 'modular_mapping_vendor_match');
  await r('modular mapped product leaves the subtree', ["UPDATE products SET category_id = 'chain-cat' WHERE id = 'chain-mod-p1'"], 'modular_mapping_category_subtree');
  await r('modular category reparented out of the subtree', ["UPDATE categories SET parent_id = 'chain-cat' WHERE id = 'chain-mod-leaf'"], 'modular_mapping_category_subtree');
  await r('modular mapping outside the subtree', [map('chain-map-x', 'chain-sys', 'seat2', 'dove', 'chain-obj')], 'modular_mapping_category_subtree');
  await r('modular mapping with another product\'s variant', [map('chain-map-x', 'chain-sys', 'seat2', 'dove', 'chain-mod-p2', 'chain-mod-p3-v2')], 'modular_mapping_variant_owner');
  await r('modular mapped variant moved to another product', ["UPDATE product_variants SET product_id = 'chain-mod-p2' WHERE id = 'chain-mod-p3-v1'"], 'modular_mapping_variant_owner');
  await r('modular product in two systems (NULL row and variant row)', [map('chain-map-x', 'chain-sys-2', 'seat', 'dove', 'chain-mod-p1', 'chain-mod-p1-v')], 'modular_mapping_one_system');
  await r('modular product in two systems (variant rows)', [map('chain-map-x', 'chain-sys-2', 'arm', 'dove', 'chain-mod-p3', 'chain-mod-p3-v2')], 'modular_mapping_one_system');
  await r('modular NULL/variant mix in one system', [map('chain-map-x', 'chain-sys', 'seat2', 'dove', 'chain-mod-p1', 'chain-mod-p1-v')], 'modular_mapping_variant_mix');
  await r('modular new mapping to a soft-deleted product', ["UPDATE products SET deleted_at = now() WHERE id = 'chain-mod-p2'", map('chain-map-x', 'chain-sys', 'seat2', 'dove', 'chain-mod-p2')], 'modular_mapping_product_live');
  // mapping: what stays free
  await a('modular mapped product soft-deleted, deactivated and repriced', [
    "UPDATE products SET deleted_at = now(), status = 'INACTIVE', price = 7 WHERE id = 'chain-mod-p1'",
    "UPDATE products SET deleted_at = NULL, status = 'ACTIVE', price = 100 WHERE id = 'chain-mod-p1'",
  ]);
  await a('modular mapped product moves inside the subtree', ["UPDATE products SET category_id = 'chain-mod-root' WHERE id = 'chain-mod-p1'", "UPDATE products SET category_id = 'chain-mod-leaf' WHERE id = 'chain-mod-p1'"]);
  await a('modular second variant row of one product in one system', [map('chain-map-3b', 'chain-sys', 'arm', 'linen', 'chain-mod-p3', 'chain-mod-p3-v2')]);
  await a('modular swap of two products between two finishes (delete before insert)', [
    map('chain-map-2', 'chain-sys', 'seat', 'linen', 'chain-mod-p2'),
    "DELETE FROM modular_system_products WHERE id IN ('chain-map-1', 'chain-map-2')",
    map('chain-map-1', 'chain-sys', 'seat', 'linen', 'chain-mod-p1'),
    map('chain-map-2', 'chain-sys', 'seat', 'dove', 'chain-mod-p2'),
  ]);
  await a('modular hard product delete cascades its mapping', [
    "INSERT INTO products (id, vendor_id, category_id, name, slug, price, width, depth, height, updated_at) VALUES ('chain-mod-h', 'chain-vendor', 'chain-mod-leaf', 'H', 'chain-mod-h', 1, 1, 1, 1, now())",
    map('chain-map-h', 'chain-sys-2', 'seat', 'dove', 'chain-mod-h'),
  ]);
  await a('modular hard product delete', ["DELETE FROM products WHERE id = 'chain-mod-h'"]);
  if ((await client.query("SELECT count(*)::int AS n FROM modular_system_products WHERE id = 'chain-map-h'")).rows[0].n !== 0)
    throw new Error('the product cascade left a mapping row behind');
  return count;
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
  // CV3-01b: the exclusive template leaf exists HIDDEN under mutfak with its placement rule on both paths.
  for (const db of [freshDb, upgradedDb]) {
    const client = await connect(db);
    try {
      const { rows } = await client.query(`SELECT c.status::text AS status, p.slug AS parent, r.allowed_anchors::text[] AS anchors, r.carries_items AS carries, r.accepts_recessed AS recessed
        FROM categories c JOIN categories p ON p.id = c.parent_id LEFT JOIN category_placement_rules r ON r.category_id = c.id WHERE c.slug = 'mutfak-modulu'`);
      const leaf = rows[0];
      if (!leaf || leaf.status !== 'HIDDEN' || leaf.parent !== 'mutfak' || leaf.anchors?.length !== 0 || leaf.carries !== true || leaf.recessed !== true)
        throw new Error(`mutfak-modulu leaf or rule missing or wrong in ${db === freshDb ? 'the fresh' : 'the upgraded'} database: ${JSON.stringify(leaf)}`);
    } finally { await client.end(); }
  }
  record('S6 data parity (fresh vs upgraded)', 'ok', `${fresh.length} categories and rules identical`);
}

// ───────────────────────────────────────── S7
// P3-0 homes backfill (20261111090000_homes, docs/tasks/mobile/P3-0-home-model.md §4.2-4.4). The migrations before it are
// deployed, rooms / designs / a template / an orphan are inserted, then the homes migration runs. S7b proves the DO $$
// assertion is fail-closed: a design on an owned template room (never in scope) must abort the whole migration.
const HOMES_MIGRATION = '20261111090000_homes';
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
// P3-2a multi-room capture (20261111090100_home_capture, docs/tasks/mobile/P3-2-multi-room-capture.md §5.4).
const HOME_CAPTURE_MIGRATION = '20261111090100_home_capture';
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

// ───────────────────────────────────────── S9
// P7 (founder decision D3, docs/architecture/subdomains-partner-admin.md): 20261201180000_vendor_application_plan on a
// database the bootstrap has filled. The live vendors (the imported open catalogue, Renoda Studio, Erkanlar) and a vendor
// that applied before P7 keep their plan and their listings; only the default flag moves, to the new hidden
// zero-listing plan, so registration finds exactly one VENDOR default. A fresh database gets no plan row from it.
const VENDOR_APPLICATION_MIGRATION = '20261201180000_vendor_application_plan';
async function s9() {
  if (!directoriesOf(headMigrations).includes(VENDOR_APPLICATION_MIGRATION)) { record('S9 vendor application plan', 'skip', 'no P7 migration'); return; }
  const pre = migrationsBefore(VENDOR_APPLICATION_MIGRATION);
  const name = await createScratch();
  deploy(name, pre);
  const client = await connect(name);
  const vendors = [
    ['chain-pv-open', 'Renoda Açık Katalog', 'APPROVED'],
    ['chain-pv-studio', 'Renoda Studio', 'APPROVED'],
    ['chain-pv-erkanlar', 'Erkanlar', 'APPROVED'],
    ['chain-pv-early', 'Early applicant', 'PENDING'],
  ];
  let before;
  try {
    // The plan rows as the bootstrap wrote them before P7 (vendor_free is the VENDOR default).
    for (const sql of [
      `INSERT INTO plan_definitions (id, audience, code, name, is_default, room_quota) VALUES ('chain-p-uf', 'END_USER', 'user_free', 'Ücretsiz', true, 3)`,
      `INSERT INTO plan_definitions (id, audience, code, name, is_default, listing_quota, model_quota, ai_enabled, ai_allowance, visual_search_quota) VALUES ('chain-p-vf', 'VENDOR', 'vendor_free', 'Satıcı Başlangıç', true, 10, 1, true, 10, 100)`,
      `INSERT INTO plan_definitions (id, audience, code, name, period, price, is_default, listing_quota, sort_order) VALUES ('chain-p-vp', 'VENDOR', 'vendor_pro_monthly', 'Satıcı Pro (Aylık)', 'MONTHLY', 999, false, 200, 1)`,
      `INSERT INTO categories (id, name, slug) VALUES ('chain-p-cat', 'Chain P7 leaf', 'chain-p7-leaf')`,
    ]) await client.query(sql);
    for (const [id, company, status] of vendors) {
      await client.query(USER_SQL(`${id}-u`));
      await client.query(`INSERT INTO vendor_profiles (id, user_id, company_name, slug, tax_id, plan_id, status, updated_at) VALUES ('${id}', '${id}-u', '${company}', '${id}', '0000000000', 'chain-p-vf', '${status}', now())`);
      if (status === 'APPROVED')
        await client.query(`INSERT INTO products (id, vendor_id, category_id, name, slug, price, width, depth, height, status, updated_at) VALUES ('${id}-p', '${id}', 'chain-p-cat', '${company} ürün', '${id}-p', 100, 1, 1, 1, 'ACTIVE', now())`);
    }
    before = (await client.query(`SELECT v.id, v.plan_id, v.status::text AS status, (SELECT count(*)::int FROM products p WHERE p.vendor_id = v.id AND p.status = 'ACTIVE') AS active FROM vendor_profiles v WHERE v.id LIKE 'chain-pv-%' ORDER BY v.id`)).rows;
  } finally { await client.end(); }
  deploy(name, headMigrations);
  assertStatusClean(name, headMigrations);
  const after = await connect(name);
  try {
    const q = async (sql) => (await after.query(sql)).rows;
    const now = await q(`SELECT v.id, v.plan_id, v.status::text AS status, (SELECT count(*)::int FROM products p WHERE p.vendor_id = v.id AND p.status = 'ACTIVE') AS active FROM vendor_profiles v WHERE v.id LIKE 'chain-pv-%' ORDER BY v.id`);
    if (JSON.stringify(now) !== JSON.stringify(before)) throw new Error(`existing vendors changed: ${JSON.stringify(before)} -> ${JSON.stringify(now)}`);
    if (now.length !== 4 || now.some((v) => v.plan_id !== 'chain-p-vf')) throw new Error(`existing vendors left vendor_free: ${JSON.stringify(now)}`);
    const plans = Object.fromEntries((await q(`SELECT code, audience::text AS audience, is_default, is_public, listing_quota, model_quota, visual_search_quota, ai_enabled, ai_allowance, price::text AS price FROM plan_definitions`)).map((p) => [p.code, p]));
    const app = plans.vendor_application;
    if (!app || app.audience !== 'VENDOR' || app.is_default !== true || app.is_public !== false || app.listing_quota !== 0 || app.model_quota !== 0 || app.visual_search_quota !== 0 || app.ai_enabled !== false || app.ai_allowance !== 0 || Number(app.price) !== 0)
      throw new Error(`vendor_application ${JSON.stringify(app)}`);
    if (plans.vendor_free.is_default !== false || plans.vendor_free.is_public !== false || plans.vendor_free.listing_quota !== 10) throw new Error(`vendor_free ${JSON.stringify(plans.vendor_free)}`);
    if (plans.vendor_pro_monthly.is_public !== true || plans.vendor_pro_monthly.is_default !== false) throw new Error(`vendor_pro_monthly ${JSON.stringify(plans.vendor_pro_monthly)}`);
    if (plans.user_free.is_default !== true || plans.user_free.is_public !== true) throw new Error(`user_free ${JSON.stringify(plans.user_free)}`);
    const defaults = (await q(`SELECT audience::text AS audience, string_agg(code, ',') AS codes FROM plan_definitions WHERE is_default GROUP BY audience ORDER BY 1`)).map((r) => `${r.audience}:${r.codes}`).join(' ');
    if (defaults !== 'END_USER:user_free VENDOR:vendor_application') throw new Error(`defaults ${defaults}`);
  } finally { await after.end(); }
  // A fresh database: the migration adds the column only; the bootstrap creates the plans.
  const fresh = await createScratch();
  deploy(fresh, headMigrations);
  const f = await connect(fresh);
  try {
    const n = (await f.query('SELECT count(*)::int AS n FROM plan_definitions')).rows[0].n;
    if (n !== 0) throw new Error(`a fresh database has ${n} plan rows after migrate deploy`);
  } finally { await f.end(); }
  record('S9 vendor application plan', 'ok', '4 existing vendors keep vendor_free and their active listings; one VENDOR default (vendor_application, hidden, 0 listings); vendor_free hidden; fresh DB has no plan rows');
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
  await run('S9 vendor application plan', s9);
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
