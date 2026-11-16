#!/usr/bin/env node
'use strict';
/**
 * Reviewed runner for CV2-24 step 4i0 (the fitted-sheet leaf `carsaf`, migration 20261119120000_catalog_carsaf_leaf; spec CV2-24-bedding-guests.md 4.2b.6, D20).
 *
 *   DATABASE_URL=postgresql://...@localhost:<port>/<any> node apps/api/test/run-catalog-carsaf.cjs
 *
 * Writes ONLY scratch databases named `carsaf_<8 hex>` that this process creates and drops (it refuses any other name). DATABASE_URL only
 * supplies a local host, port and credentials; no named database is ever opened. No HTTP server, Redis or storage client.
 *
 *  A  head-built: empty scratch -> `prisma migrate deploy` (the full chain, soft-host v2 before this one): the HIDDEN leaf `carsaf` under `dekorasyon`
 *     (sort 14, SURFACE only, no soft host of its own), `yatak` and `cocuk-karyolasi` hold the frozen `to` rules, every other soft-host row is untouched;
 *     a second `migrate deploy` applies nothing; the body re-run changes nothing; the dev seed's merged rules equal the migrated state.
 *  B  pre-carsaf (the chain without this migration): the two hosts hold the v2 rules; this migration -> written 2; the inverse restores the pre state
 *     exactly (updated_at excepted); the head-built database equals the pre-carsaf database + this migration.
 *  C  admin-safe, on the pre-carsaf database: an admin-edited yatak row is kept with a NOTICE and the other host is written; the inverse leaves an
 *     admin-edited row alone.
 *  D  fail closed, each in a rolled-back transaction on the pre-carsaf database: no `dekorasyon` root, a host that is no longer a leaf, a host without a
 *     rule row, `carsaf` already under another parent; each raises the documented message and nothing stays applied.
 */
const { randomBytes } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { createRequire } = require('node:module');
const { resolve, join } = require('node:path');


const apiRoot = resolve(__dirname, '..');
const repoRoot = resolve(apiRoot, '../..');
const req = createRequire(join(apiRoot, 'package.json'));
const { Client } = req('pg');
const migrationRoot = join(apiRoot, 'prisma/migrations');
const prismaBin = join(apiRoot, 'node_modules/.bin/prisma');
const tsxBin = join(apiRoot, 'node_modules/.bin/tsx');
const SCRATCH = /^carsaf_[0-9a-f]{8}$/;

const input = { ...process.env };
req('dotenv').config({ path: [join(apiRoot, '.env'), join(repoRoot, '.env')], processEnv: input, quiet: true });
const base = new URL(input.DATABASE_URL || 'x:');
if (!['postgres:', 'postgresql:'].includes(base.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname))
  throw new Error('A local Postgres DATABASE_URL is required (only its host, port and credentials are used)');
const urlFor = (name) => { const u = new URL(base.href); u.pathname = `/${name}`; u.search = ''; return u.href; };
const must = (ok, message) => { if (!ok) throw new Error(message); };
const created = [];
const tmpDirs = [];
const clients = [];
const log = (m) => console.log(m);

async function admin(text) {
  const c = new Client({ connectionString: urlFor('postgres') });
  await c.connect();
  try { await c.query(text); } finally { await c.end(); }
}
async function scratch() {
  const name = `carsaf_${randomBytes(4).toString('hex')}`;
  must(SCRATCH.test(name), 'bad scratch name');
  await admin(`CREATE DATABASE ${name}`);
  created.push(name);
  const db = new Client({ connectionString: urlFor(name) });
  await db.connect();
  clients.push(db);
  db.notices = [];
  db.on('notice', (n) => db.notices.push(n.message));
  return { name, db };
}
function deploy(name, migrations) {
  const dir = mkdtempSync(join(tmpdir(), 'carsaf-cfg-'));
  tmpDirs.push(dir);
  const file = join(dir, 'prisma.carsaf.config.mjs');
  writeFileSync(file, `export default ${JSON.stringify({ schema: join(apiRoot, 'prisma/schema.prisma'), migrations: { path: migrations }, datasource: { url: urlFor(name) } })};\n`);
  const r = spawnSync(prismaBin, ['migrate', 'deploy', '--config', file], { cwd: apiRoot, env: { PATH: input.PATH, HOME: input.HOME, DATABASE_URL: base.href }, encoding: 'utf8' });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}
const rows = async (db, text) => (await db.query(text)).rows;
const RULES = `SELECT c.slug, r.soft_host_guests AS guests, r.soft_host_seat_fraction AS fraction FROM category_placement_rules r JOIN categories c ON c.id = r.category_id WHERE r.soft_host_guests <> '{}' OR r.soft_host_seat_fraction IS NOT NULL ORDER BY c.slug`;
const FP = `SELECT count(*)::int AS n, md5(coalesce(string_agg(c.slug || '|' || r.soft_host_guests::text || '|' || coalesce(r.soft_host_seat_fraction::text, '-') || '|' || r.allowed_anchors::text || '|' || r.default_anchor::text || '|' || r.carries_items::text, ';' ORDER BY c.slug), '')) AS h FROM category_placement_rules r JOIN categories c ON c.id = r.category_id`;
const V3 = '20261119120000_catalog_carsaf_leaf';
const sql = readFileSync(join(migrationRoot, V3, 'migration.sql'), 'utf8');
const inverse = sql.split('\n').filter((l) => l.startsWith('--| ')).map((l) => l.slice(4)).join('\n');
const frozen = JSON.parse(readFileSync(join(apiRoot, 'prisma/seed/catalog-cv224-carsaf-v1.json'), 'utf8'));
const TO = Object.fromEntries(Object.entries(frozen.softHosts).map(([s, h]) => [s, { guests: h.to.guests, fraction: h.to.seatFraction }]));
const FROM = Object.fromEntries(Object.entries(frozen.softHosts).map(([s, h]) => [s, { guests: h.from.guests, fraction: h.from.seatFraction }]));
const sortObj = (o) => JSON.stringify(Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]])));
const toObj = (rs) => Object.fromEntries(rs.map((r) => [r.slug, { guests: r.guests, fraction: r.fraction }]));
async function tx(db, text) { // one transaction, as `prisma migrate deploy` applies a migration
  db.notices.length = 0;
  await db.query('BEGIN');
  try { await db.query(text); await db.query('COMMIT'); } catch (e) { await db.query('ROLLBACK'); throw e; }
}
const summary = (db) => db.notices.find((n) => n.startsWith('catalog_carsaf: category'));
const CAT = "SELECT c.slug, p.slug AS parent, c.depth, c.sort_order, c.status::text AS status, c.name, c.name_en, c.room_types::text AS rooms FROM categories c LEFT JOIN categories p ON p.id = c.parent_id WHERE c.slug = 'carsaf'";
const RULE = "SELECT r.default_anchor::text AS da, r.default_fixture::text AS df, r.allowed_anchors::text AS aa, r.carries_items, r.soft_host_guests AS guests, r.soft_host_seat_fraction AS fraction, r.accepts_recessed, r.default_recess_depth FROM category_placement_rules r JOIN categories c ON c.id = r.category_id WHERE c.slug = 'carsaf'";
const ALLCATS = "SELECT count(*)::int AS n, md5(coalesce(string_agg(c.slug || '|' || coalesce(p.slug, '-') || '|' || c.depth::text || '|' || c.sort_order::text || '|' || c.status::text, ';' ORDER BY c.slug), '')) AS h FROM categories c LEFT JOIN categories p ON p.id = c.parent_id";

async function main() {
  const pre = mkdtempSync(join(tmpdir(), 'carsaf-mig-'));
  tmpDirs.push(pre);
  for (const d of readdirSync(migrationRoot, { withFileTypes: true })) {
    if (d.name === V3) continue;
    cpSync(join(migrationRoot, d.name), join(pre, d.name), { recursive: true });
  }
  // A: head-built
  const A = await scratch();
  const dA = deploy(A.name, migrationRoot);
  must(dA.status === 0, `A: migrate deploy failed:\n${dA.out.slice(-1500)}`);
  const catA = await rows(A.db, CAT);
  must(catA.length === 1, 'A: carsaf is missing');
  must(JSON.stringify(catA[0]) === JSON.stringify({ slug: 'carsaf', parent: 'dekorasyon', depth: 1, sort_order: 14, status: 'HIDDEN', name: '\u00c7ar\u015faf', name_en: 'Fitted Sheets', rooms: '{BEDROOM,KIDS,HOSPITALITY}' }), `A: the carsaf category is wrong: ${JSON.stringify(catA[0])}`);
  const ruleA = await rows(A.db, RULE);
  must(ruleA.length === 1 && ruleA[0].da === 'SURFACE' && ruleA[0].df === 'NONE' && ruleA[0].aa === '{SURFACE}' && ruleA[0].carries_items === false && ruleA[0].guests.length === 0 && ruleA[0].fraction === null && ruleA[0].accepts_recessed === false && ruleA[0].default_recess_depth === null, `A: the carsaf rule is wrong: ${JSON.stringify(ruleA)}`);
  const hostsA = toObj(await rows(A.db, RULES));
  for (const s of Object.keys(TO)) must(JSON.stringify(hostsA[s]) === JSON.stringify(TO[s]), `A: ${s} does not hold the frozen to rule: ${JSON.stringify(hostsA[s])}`);
  log('PASS A1 empty -> head: carsaf is a HIDDEN leaf under dekorasyon (sort 14) with a SURFACE-only rule; yatak and cocuk-karyolasi hold the frozen `to` rules');
  const v2 = JSON.parse(readFileSync(join(apiRoot, 'prisma/seed/category-soft-host-v2.json'), 'utf8')).hosts;
  for (const s of ['kanepe', 'moduler-kanepe', 'koltuk', 'berjer']) must(JSON.stringify(hostsA[s]) === JSON.stringify({ guests: v2[s].to.guests, fraction: v2[s].to.seatFraction }), `A: ${s} (not a carsaf host) changed`);
  log('PASS A2 the four sofa hosts keep their v2 rules');
  const again = deploy(A.name, migrationRoot);
  must(again.status === 0 && /No pending migrations to apply/.test(again.out), `A: the second migrate deploy is not a no-op:\n${again.out.slice(-600)}`);
  const fpA = (await rows(A.db, FP))[0];
  const catFpA = (await rows(A.db, ALLCATS))[0];
  const ts0 = JSON.stringify(await rows(A.db, 'SELECT category_id, updated_at FROM category_placement_rules ORDER BY category_id'));
  await tx(A.db, sql);
  must(summary(A.db) === 'catalog_carsaf: category 0, rule 0, hosts written 0, already 2, kept 0', `A: the body re-run is not a no-op: ${summary(A.db)}`);
  must(JSON.stringify((await rows(A.db, FP))[0]) === JSON.stringify(fpA) && JSON.stringify((await rows(A.db, ALLCATS))[0]) === JSON.stringify(catFpA), 'A: the re-run changed rules or categories');
  must(JSON.stringify(await rows(A.db, 'SELECT category_id, updated_at FROM category_placement_rules ORDER BY category_id')) === ts0, 'A: the re-run touched updated_at');
  log('PASS A3 second `prisma migrate deploy` applies nothing; the body re-run: category 0, rule 0, written 0, already 2, kept 0; rows and updated_at unchanged');
  const merged = spawnSync(tsxBin, ['-e', "import('./prisma/seed/catalog.ts').then((m) => process.stdout.write(JSON.stringify(m.softHostRulesMerged())))"], { cwd: apiRoot, encoding: 'utf8' });
  must(merged.status === 0, `A: cannot load softHostRulesMerged: ${merged.stderr}`);
  const seedRules = JSON.parse(merged.stdout);
  const migrated = toObj(await rows(A.db, RULES));
  for (const s of Object.keys(TO)) must(JSON.stringify({ guests: seedRules[s].guests, fraction: seedRules[s].seatFraction }) === JSON.stringify(migrated[s]), `A: the dev seed differs from the migrated ${s}`);
  log('PASS A4 softHostRulesMerged (dev seed) equals the migrated carsaf hosts');

  // B: pre-carsaf
  const B = await scratch();
  const dB = deploy(B.name, pre);
  must(dB.status === 0, `B: pre-carsaf deploy failed:\n${dB.out.slice(-1500)}`);
  must((await rows(B.db, CAT)).length === 0, 'B: carsaf exists before its migration');
  const preHosts = toObj(await rows(B.db, RULES));
  for (const s of Object.keys(FROM)) must(JSON.stringify(preHosts[s]) === JSON.stringify(FROM[s]), `B: ${s} does not hold the v2 rule before carsaf`);
  const fpPre = (await rows(B.db, FP))[0];
  const catFpPre = (await rows(B.db, ALLCATS))[0];
  log('PASS B1 pre-carsaf: no carsaf; yatak and cocuk-karyolasi hold the v2 rules');
  await tx(B.db, sql);
  must(summary(B.db) === 'catalog_carsaf: category 1, rule 1, hosts written 2, already 0, kept 0', `B: first run: ${summary(B.db)}`);
  must(JSON.stringify((await rows(B.db, FP))[0]) === JSON.stringify(fpA) && JSON.stringify((await rows(B.db, ALLCATS))[0]) === JSON.stringify(catFpA), 'B: pre-carsaf + carsaf differs from the head-built database');
  log('PASS B2 pre-carsaf + carsaf -> category 1, rule 1, written 2; equals the head-built database (S6-style parity)');
  await tx(B.db, inverse);
  must((await rows(B.db, CAT)).length === 0 && JSON.stringify((await rows(B.db, FP))[0]) === JSON.stringify(fpPre) && JSON.stringify((await rows(B.db, ALLCATS))[0]) === JSON.stringify(catFpPre), 'B: the inverse did not restore the pre state');
  await tx(B.db, inverse);
  must(JSON.stringify((await rows(B.db, FP))[0]) === JSON.stringify(fpPre), 'B: a second inverse changed rules');
  log('PASS B3 inverse restores the pre-carsaf rules and categories exactly (and is idempotent)');

  // C: admin-safe, on B (pre state)
  await B.db.query("UPDATE category_placement_rules r SET soft_host_guests = ARRAY['kirlent','yastik']::text[], soft_host_seat_fraction = 0.5 FROM categories c WHERE c.id = r.category_id AND c.slug = 'yatak'");
  await tx(B.db, sql);
  must(summary(B.db) === 'catalog_carsaf: category 1, rule 1, hosts written 1, already 0, kept 1', `C: ${summary(B.db)}`);
  must(B.db.notices.some((n) => n.includes('rule for yatak was edited')), 'C: no NOTICE for the kept rule');
  const afterC = toObj(await rows(B.db, RULES));
  must(JSON.stringify(afterC.yatak) === JSON.stringify({ guests: ['kirlent', 'yastik'], fraction: 0.5 }), 'C: the admin-edited yatak row was overwritten');
  must(JSON.stringify(afterC['cocuk-karyolasi']) === JSON.stringify(TO['cocuk-karyolasi']), 'C: cocuk-karyolasi was not written');
  log('PASS C1 an admin-edited yatak row is kept with a NOTICE; cocuk-karyolasi is written; the leaf is created');
  await tx(B.db, inverse);
  const afterInv = toObj(await rows(B.db, RULES));
  must(JSON.stringify(afterInv.yatak) === JSON.stringify({ guests: ['kirlent', 'yastik'], fraction: 0.5 }), 'C: the inverse touched the admin-edited row');
  must(JSON.stringify(afterInv['cocuk-karyolasi']) === JSON.stringify(FROM['cocuk-karyolasi']), 'C: the inverse did not restore cocuk-karyolasi');
  log('PASS C2 the inverse leaves an admin-edited row alone and restores the written one');
  await tx(B.db, sql); // the inverse removed the unused leaf: create it again, then edit it as an admin would
  await B.db.query("UPDATE categories SET status = 'ACTIVE' WHERE slug = 'carsaf'");
  await tx(B.db, sql);
  must((await rows(B.db, CAT))[0].status === 'ACTIVE', 'C: a re-run overwrote an admin-edited category (status)');
  log('PASS C3 a re-run never overwrites an existing category row (status ACTIVE kept)');

  // D: fail closed, each rolled back, on a fresh pre-carsaf database
  const D = await scratch();
  const dD = deploy(D.name, pre);
  must(dD.status === 0, `D: pre-carsaf deploy failed:\n${dD.out.slice(-800)}`);
  const fpD = JSON.stringify([(await rows(D.db, FP))[0], (await rows(D.db, ALLCATS))[0]]);
  const refuse = async (label, mutation, message) => {
    await D.db.query('BEGIN');
    let err = null;
    try { await D.db.query(mutation); await D.db.query('SAVEPOINT s'); await D.db.query(sql); } catch (e) { err = e; }
    await D.db.query('ROLLBACK');
    must(err && err.message === message, `D ${label}: expected "${message}", got "${err && err.message}"`);
    must(JSON.stringify([(await rows(D.db, FP))[0], (await rows(D.db, ALLCATS))[0]]) === fpD, `D ${label}: something stayed applied`);
    log(`PASS D ${label}: raises "${message}"`);
  };
  await refuse('missing parent root', "UPDATE categories SET slug = 'dekorasyon-x' WHERE slug = 'dekorasyon'", 'catalog_carsaf: parent root dekorasyon missing');
  await refuse('missing host leaf', "UPDATE categories SET slug = 'cocuk-karyolasi-x' WHERE slug = 'cocuk-karyolasi'", 'catalog_carsaf: host leaf cocuk-karyolasi missing');
  await refuse('host no longer a leaf', "INSERT INTO categories (id, slug, name, parent_id, depth) SELECT 'x-child', 'x-child', 'x', id, depth + 1 FROM categories WHERE slug = 'yatak'", 'catalog_carsaf: host leaf yatak missing');
  await refuse('host without a rule row', "DELETE FROM category_placement_rules WHERE category_id = (SELECT id FROM categories WHERE slug = 'yatak')", 'catalog_carsaf: host yatak has no placement rule');
  await refuse('carsaf under another parent', "INSERT INTO categories (id, slug, name, parent_id, depth) SELECT 'x-carsaf', 'carsaf', 'x', id, depth + 1 FROM categories WHERE slug = 'aydinlatma'", 'catalog_carsaf: carsaf exists under another parent or has children');
  log('ALL OK');
}

(async () => {
  let failure = null;
  try { await main(); } catch (e) { failure = e; }
  for (const c of clients) { try { await c.end(); } catch { /* already closed */ } }
  for (const name of created) { try { must(SCRATCH.test(name), 'refusing'); await admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); } catch (e) { console.error(`could not drop ${name}: ${e.message}`); } }
  for (const d of tmpDirs) rmSync(d, { recursive: true, force: true });
  if (failure) { console.error(`FAIL ${failure.message}`); process.exit(1); }
})();
